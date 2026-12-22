const adminDashboard = document.getElementById('adminDashboard');
const dashboardMessage = document.getElementById('dashboardMessage');
const staffSessionInfo = document.getElementById('staffSessionInfo');

const roomTypes = [
    'Standard Room',
    'Deluxe Room',
    'VIP Suite',
    'Suite',
    'Twin Room',
    'Family Room',
    'Shared Bed Space'
];
const floors = ['First Floor', 'Second Floor', 'Third Floor', 'Fourth Floor'];
const housekeepingStatuses = ['clean', 'dirty', 'cleaning', 'inspecting', 'maintenance', 'out_of_service'];
const staffRoles = [
    'manager', 'reception', 'kitchen', 'housekeeping', 'maintenance',
    'inventory_manager', 'storekeeper', 'purchasing_officer', 'accountant'
];

let currentUser = null;
let loadedRooms = [];
let loadedRoomUnits = [];
let loadedMenuItems = [];
let loadedMenuCategories = [];
let loadedHousekeepingTasks = [];
let loadedHousekeepingStaff = [];
let loadedHousekeepingLogs = [];
let loadedHousekeepingInspections = [];
let loadedOperationsData = null;
let loadedRoomStatusHistory = [];
let loadedMaintenanceRooms = [];
let loadedMaintenanceTechnicians = [];
let loadedMaintenanceEquipment = [];
let loadedMaintenanceTickets = [];
let loadedMaintenanceLogs = [];

async function request(url, options) {
    const response = await fetch(url, {
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        ...options
    });
    const pricingNotice = document.getElementById('adminMenuDemoNotice');
    if (pricingNotice && response.headers.get('X-Menu-Pricing-Mode')) {
        pricingNotice.hidden = response.headers.get('X-Menu-Pricing-Mode') !== 'demo';
    }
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

function showAdminToast(message, isError) {
    const stack = document.getElementById('adminToastStack');
    if (!stack || !message) return;
    const toast = document.createElement('div');
    toast.className = `agh-toast ${isError ? 'is-error' : 'is-success'}`;
    const textNode = document.createElement('span');
    textNode.textContent = message;
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'agh-toast-close';
    closeBtn.setAttribute('aria-label', 'Dismiss notification');
    closeBtn.textContent = '×';
    closeBtn.addEventListener('click', () => toast.remove());
    toast.append(textNode, closeBtn);
    stack.appendChild(toast);
    while (stack.children.length > 4) {
        stack.firstElementChild.remove();
    }
    window.setTimeout(() => {
        if (toast.isConnected) toast.remove();
    }, 4500);
}

function showMessage(target, message, isError) {
    target.textContent = message;
    target.classList.toggle('is-error', Boolean(isError));
    target.classList.toggle('is-success', Boolean(message) && !isError);
    if (message && target.id && (isError || target.id === 'dashboardMessage' || /saved|created|updated|deleted|checked|approved|cancelled|received|recorded|sent|published|rejected/i.test(message))) {
        showAdminToast(message, isError);
    }
}

function openAdminActionDialog({ title = 'Confirm Action', message = '', mode = 'confirm', placeholder = '', confirmLabel = 'Confirm' }) {
    const modal = document.getElementById('adminActionModal');
    const titleEl = document.getElementById('adminActionModalTitle');
    const msgEl = document.getElementById('adminActionModalMessage');
    const inputEl = document.getElementById('adminActionModalInput');
    const confirmBtn = document.getElementById('adminActionModalConfirm');
    const cancelBtn = document.getElementById('adminActionModalCancel');
    const closeBtn = document.getElementById('adminActionModalClose');

    if (!modal || !titleEl || !msgEl || !confirmBtn || !cancelBtn) {
        if (mode === 'prompt') {
            return Promise.resolve(window.prompt(message) || '');
        }
        return Promise.resolve(window.confirm(message));
    }

    titleEl.textContent = title;
    msgEl.textContent = message;
    confirmBtn.textContent = confirmLabel;

    if (inputEl) {
        if (mode === 'prompt') {
            inputEl.hidden = false;
            inputEl.value = '';
            inputEl.placeholder = placeholder || 'Enter details...';
        } else {
            inputEl.hidden = true;
            inputEl.value = '';
        }
    }

    return new Promise(resolve => {
        let settled = false;
        function cleanup(result) {
            if (settled) return;
            settled = true;
            confirmBtn.removeEventListener('click', onConfirm);
            cancelBtn.removeEventListener('click', onCancel);
            if (closeBtn) closeBtn.removeEventListener('click', onCancel);
            modal.removeEventListener('cancel', onCancel);
            if (typeof modal.close === 'function' && modal.open) {
                modal.close();
            } else {
                modal.removeAttribute('open');
            }
            resolve(result);
        }

        function onConfirm() {
            if (mode === 'prompt') {
                const value = inputEl ? inputEl.value.trim() : '';
                if (!value) {
                    if (inputEl) inputEl.focus();
                    return;
                }
                cleanup(value);
                return;
            }
            cleanup(true);
        }

        function onCancel() {
            cleanup(mode === 'prompt' ? '' : false);
        }

        confirmBtn.addEventListener('click', onConfirm);
        cancelBtn.addEventListener('click', onCancel);
        if (closeBtn) closeBtn.addEventListener('click', onCancel);
        modal.addEventListener('cancel', onCancel);

        if (typeof modal.showModal === 'function') {
            modal.showModal();
        } else {
            modal.setAttribute('open', '');
        }
        if (mode === 'prompt' && inputEl) {
            inputEl.focus();
        } else {
            confirmBtn.focus();
        }
    });
}

function openAdminConfirmDialog(message, title = 'Confirm Action', confirmLabel = 'Confirm') {
    return openAdminActionDialog({ title, message, mode: 'confirm', confirmLabel });
}

function openAdminPromptDialog(message, title = 'Reason Required', placeholder = 'Enter reason...') {
    return openAdminActionDialog({ title, message, mode: 'prompt', placeholder, confirmLabel: 'Submit' });
}

function buildOverviewSvgBars(items, maxValue) {
    const safeMax = Math.max(1, maxValue || 0, ...items.map(i => Math.abs(i.value || 0)));
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    const rowHeight = 32;
    const width = 460;
    const height = Math.max(80, items.length * rowHeight + 12);
    svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
    svg.setAttribute('class', 'admin-svg-chart');
    svg.setAttribute('role', 'img');

    items.forEach((item, index) => {
        const y = index * rowHeight + 8;
        const label = document.createElementNS(ns, 'text');
        label.setAttribute('x', '0');
        label.setAttribute('y', String(y + 15));
        label.setAttribute('fill', '#252525');
        label.setAttribute('font-size', '12');
        label.setAttribute('font-weight', '600');
        label.textContent = item.label;

        const track = document.createElementNS(ns, 'rect');
        track.setAttribute('x', '140');
        track.setAttribute('y', String(y + 4));
        track.setAttribute('width', '210');
        track.setAttribute('height', '14');
        track.setAttribute('rx', '7');
        track.setAttribute('fill', '#F1F2F4');

        const ratio = Math.min(1, Math.max(0, Math.abs(item.value || 0) / safeMax));
        const bar = document.createElementNS(ns, 'rect');
        bar.setAttribute('x', '140');
        bar.setAttribute('y', String(y + 4));
        bar.setAttribute('width', String(Math.max(item.value ? 6 : 0, Math.round(ratio * 210))));
        bar.setAttribute('height', '14');
        bar.setAttribute('rx', '7');
        bar.setAttribute('fill', item.color || '#10243A');

        const valText = document.createElementNS(ns, 'text');
        valText.setAttribute('x', '360');
        valText.setAttribute('y', String(y + 15));
        valText.setAttribute('fill', '#10243A');
        valText.setAttribute('font-size', '12');
        valText.setAttribute('font-weight', '700');
        valText.textContent = item.display || String(item.value || 0);

        svg.append(label, track, bar, valText);
    });
    return svg;
}

function renderOverviewCharts(overview) {
    const opsWrap = document.getElementById('overviewOperationsChartWrap');
    if (opsWrap) {
        const total = Number(overview.totalRooms || 0);
        const items = [
            { label: 'Available Rooms', value: Number(overview.availableRooms || 0), color: '#198754' },
            { label: 'Occupied Rooms', value: Number(overview.occupiedRooms || 0), color: '#1D4ED8' },
            { label: 'Dirty / Maint.', value: Number(overview.dirtyRooms || 0) + Number(overview.maintenanceRooms || 0), color: '#B45309' },
            { label: 'Confirmed Stays', value: Number(overview.confirmedBookings || 0), color: '#C9A45C' },
            { label: 'Pending Stays', value: Number(overview.pendingBookings || 0), color: '#10243A' }
        ];
        opsWrap.replaceChildren(buildOverviewSvgBars(items, Math.max(total, overview.totalBookings || 1)));
    }

    const finCard = document.getElementById('overviewFinanceChartCard');
    const finWrap = document.getElementById('overviewFinanceChartWrap');
    if (finCard && finWrap) {
        const showFinance = Boolean(overview.revenueSummary && overview.expenseSummary && overview.profitSummary);
        finCard.hidden = !showFinance;
        if (showFinance) {
            const items = [
                {
                    label: 'Month Revenue',
                    value: Number(overview.revenueSummary.monthNetRevenue || 0),
                    display: formatEtb(overview.revenueSummary.monthNetRevenue),
                    color: '#10243A'
                },
                {
                    label: 'Month Expenses',
                    value: Number(overview.expenseSummary.monthExpenses || 0),
                    display: formatEtb(overview.expenseSummary.monthExpenses),
                    color: '#B91C1C'
                },
                {
                    label: 'Month Net Profit',
                    value: Number(overview.profitSummary.monthNetProfit || 0),
                    display: formatEtb(overview.profitSummary.monthNetProfit),
                    color: Number(overview.profitSummary.monthNetProfit) >= 0 ? '#198754' : '#B91C1C'
                },
                {
                    label: 'Total Net Profit',
                    value: Number(overview.profitSummary.totalNetProfit || 0),
                    display: formatEtb(overview.profitSummary.totalNetProfit),
                    color: '#C9A45C'
                }
            ];
            finWrap.replaceChildren(buildOverviewSvgBars(items));
        }
    }
}

function makeElement(tag, className, value) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (value !== undefined) node.textContent = value;
    return node;
}

function formatEtb(value) {
    return `${new Intl.NumberFormat('en').format(value)} ETB`;
}

function createSelect(values, selected) {
    const select = document.createElement('select');
    values.forEach(value => {
        const option = document.createElement('option');
        option.value = value;
        option.textContent = value;
        option.selected = value === selected;
        select.appendChild(option);
    });
    return select;
}

function showEmpty(container, message) {
    container.replaceChildren(makeElement('p', 'admin-empty', message));
}

function populateRoomTypeSelect(selectElement) {
    roomTypes.forEach(roomType => {
        const option = document.createElement('option');
        option.value = roomType;
        option.textContent = roomType;
        selectElement.appendChild(option);
    });
}

function hasRole(...roles) {
    return Boolean(currentUser && roles.includes(currentUser.role));
}

function activateTab(tabName) {
    document.querySelectorAll('[data-admin-tab]').forEach(tab => {
        const active = tab.dataset.adminTab === tabName && !tab.hidden;
        tab.classList.toggle('is-active', active);
        tab.setAttribute('aria-selected', String(active));
    });
    document.querySelectorAll('.admin-panel').forEach(panel => {
        panel.hidden = panel.id !== `adminPanel${tabName[0].toUpperCase()}${tabName.slice(1)}`;
    });
}

function applyRoleVisibility() {
    const tabs = Array.from(document.querySelectorAll('[data-admin-tab]'));
    let firstVisibleTab = null;
    tabs.forEach(tab => {
        const allowedRoles = (tab.dataset.roles || '').split(',').filter(Boolean);
        const allowed = currentUser ? allowedRoles.includes(currentUser.role) : false;
        tab.hidden = !allowed;
        if (allowed && !firstVisibleTab) {
            firstVisibleTab = tab.dataset.adminTab;
        }
    });
    document.querySelectorAll('.admin-nav-group').forEach(group => {
        const hasVisible = Array.from(group.querySelectorAll('.admin-tab')).some(t => !t.hidden);
        group.hidden = !hasVisible;
    });
    const activeTab = tabs.find(tab => tab.classList.contains('is-active') && !tab.hidden);
    if (activeTab) {
        activateTab(activeTab.dataset.adminTab);
    } else if (firstVisibleTab) {
        activateTab(firstVisibleTab);
    }
}

const adminSidebar = document.getElementById('adminSidebar');
const adminSidebarToggle = document.getElementById('adminSidebarToggle');
const adminSidebarClose = document.getElementById('adminSidebarClose');
function closeAdminSidebar() {
    if (adminSidebar) adminSidebar.classList.remove('is-open');
    if (adminSidebarToggle) adminSidebarToggle.setAttribute('aria-expanded', 'false');
}
if (adminSidebarToggle && adminSidebar) {
    adminSidebarToggle.addEventListener('click', () => {
        const isOpen = adminSidebar.classList.toggle('is-open');
        adminSidebarToggle.setAttribute('aria-expanded', String(isOpen));
    });
}
if (adminSidebarClose) {
    adminSidebarClose.addEventListener('click', closeAdminSidebar);
}
if (adminSidebar) {
    adminSidebar.addEventListener('click', event => {
        if (event.target.closest('[data-admin-tab]') && window.innerWidth <= 1120) {
            closeAdminSidebar();
        }
    });
}

const roomTypeSelect = document.getElementById('adminRoomType');
const roomUnitTypeSelect = document.getElementById('roomUnitType');
const walkinRoomTypeSelect = document.getElementById('walkinRoomType');
const bookingFilterRoomTypeSelect = document.getElementById('bookingFilterRoomType');
const calendarRoomTypeSelect = document.getElementById('calendarRoomType');
populateRoomTypeSelect(roomTypeSelect);
populateRoomTypeSelect(roomUnitTypeSelect);
populateRoomTypeSelect(walkinRoomTypeSelect);
if (bookingFilterRoomTypeSelect) populateRoomTypeSelect(bookingFilterRoomTypeSelect);
if (calendarRoomTypeSelect) populateRoomTypeSelect(calendarRoomTypeSelect);

function hotelToday() {
    const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
        timeZone: 'Africa/Addis_Ababa',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
    }).formatToParts(new Date()).map(part => [part.type, part.value]));
    return `${parts.year}-${parts.month}-${parts.day}`;
}

function initDefaultDates() {
    const today = hotelToday();
    const tomorrow = new Date(Date.parse(`${today}T00:00:00Z`) + 86400000).toISOString().slice(0, 10);
    const sixDaysAhead = new Date(Date.parse(`${today}T00:00:00Z`) + 6 * 86400000).toISOString().slice(0, 10);
    const calFrom = document.getElementById('calendarFrom');
    const calTo = document.getElementById('calendarTo');
    if (calFrom && !calFrom.value) calFrom.value = today;
    if (calTo && !calTo.value) calTo.value = sixDaysAhead;
    const walkinIn = document.getElementById('walkinCheckIn');
    const walkinOut = document.getElementById('walkinCheckOut');
    if (walkinIn && !walkinIn.value) walkinIn.value = today;
    if (walkinOut && !walkinOut.value) walkinOut.value = tomorrow;
    const paidAt = document.getElementById('paymentPaidAt');
    if (paidAt && !paidAt.value) paidAt.value = today;
    const otherIncomeDate = document.getElementById('otherIncomeDateInput');
    if (otherIncomeDate && !otherIncomeDate.value) otherIncomeDate.value = today;
    const expenseDate = document.getElementById('expenseDateInput');
    if (expenseDate && !expenseDate.value) expenseDate.value = today;
    const hkTaskDueDate = document.getElementById('hkTaskDueDate');
    if (hkTaskDueDate && !hkTaskDueDate.value) hkTaskDueDate.value = today;
    const finFrom = document.getElementById('financeFrom');
    const finTo = document.getElementById('financeTo');
    if (finFrom && !finFrom.value) finFrom.value = `${today.slice(0, 7)}-01`;
    if (finTo && !finTo.value) finTo.value = today;
    const mntFrom = document.getElementById('mntReportFrom');
    const mntTo = document.getElementById('mntReportTo');
    if (mntFrom && !mntFrom.value) mntFrom.value = `${today.slice(0, 7)}-01`;
    if (mntTo && !mntTo.value) mntTo.value = today;
    ['inventoryDashboardTo', 'inventoryHistoryTo', 'inventoryReportTo'].forEach(id => {
        const input = document.getElementById(id);
        if (input && !input.value) input.value = today;
    });
    ['inventoryDashboardFrom', 'inventoryHistoryFrom', 'inventoryReportFrom'].forEach(id => {
        const input = document.getElementById(id);
        if (input && !input.value) input.value = `${today.slice(0, 7)}-01`;
    });
    const supplierInvoiceDate = document.querySelector('#supplierInvoiceForm [name="invoiceDate"]');
    const supplierPaymentDate = document.querySelector('#supplierPaymentForm [name="paymentDate"]');
    if (supplierInvoiceDate && !supplierInvoiceDate.value) supplierInvoiceDate.value = today;
    if (supplierPaymentDate && !supplierPaymentDate.value) supplierPaymentDate.value = today;
}
initDefaultDates();

function updateRoomForm(rooms) {
    const room = rooms.find(item => item.roomType === roomTypeSelect.value);
    document.getElementById('adminNightlyRate').value = room ? room.nightlyRate : '';
    document.getElementById('adminCapacity').value = room ? room.capacity : '';
    document.getElementById('adminRoomActive').value = room ? String(room.active) : 'true';
    document.querySelectorAll('.admin-inventory').forEach(input => {
        const saved = room && room.inventory.find(item => item.floor === input.dataset.floor);
        input.value = saved ? saved.units : 0;
    });
}

roomTypeSelect.addEventListener('change', () => updateRoomForm(loadedRooms));

async function loadOverview() {
    const overview = await request('/api/admin/overview');
    document.getElementById('summaryRooms').textContent = `${overview.cleanRooms} / ${overview.totalRooms}`;
    const availEl = document.getElementById('summaryAvailability');
    if (availEl) availEl.textContent = `${overview.availableRooms || 0} / ${overview.occupiedRooms || 0}`;
    document.getElementById('summaryHousekeeping').textContent = `${overview.dirtyRooms} / ${overview.maintenanceRooms}`;
    const resEl = document.getElementById('summaryReservations');
    if (resEl) {
        resEl.textContent = `${overview.totalBookings || 0} / ${overview.confirmedBookings || 0} / ${overview.pendingBookings || 0} / ${overview.cancelledBookings || 0}`;
    }
    document.getElementById('summaryCheckInsOuts').textContent = `${overview.todaysCheckIns} / ${overview.todaysCheckOuts}`;
    const custOrdersEl = document.getElementById('summaryCustomersOrders');
    if (custOrdersEl) custOrdersEl.textContent = `${overview.totalCustomers || 0} / ${overview.totalOrders || 0}`;
    document.getElementById('summaryOrdersReviews').textContent = `${overview.activeOrders} / ${overview.pendingReviews}`;
    updateAdminNotificationBadges(overview.unreadNotifications || 0);
    const reviewsTabBadge = document.getElementById('adminReviewsTabBadge');
    if (reviewsTabBadge) {
        const pendingReviewsCount = Number(overview.pendingReviews || 0);
        reviewsTabBadge.textContent = String(pendingReviewsCount);
        reviewsTabBadge.hidden = pendingReviewsCount <= 0;
    }

    const financeCard = document.getElementById('summaryFinanceCard');
    const profitCard = document.getElementById('summaryProfitCard');
    if (financeCard && profitCard) {
        const showFinance = Boolean(overview.revenueSummary && overview.expenseSummary && overview.profitSummary);
        financeCard.hidden = !showFinance;
        profitCard.hidden = !showFinance;
        if (showFinance) {
            document.getElementById('summaryRevenueExpenses').textContent =
                `${formatEtb(overview.revenueSummary.monthNetRevenue)} / ${formatEtb(overview.expenseSummary.monthExpenses)}`;
            document.getElementById('summaryNetProfit').textContent =
                `${formatEtb(overview.profitSummary.monthNetProfit)} / ${formatEtb(overview.profitSummary.totalNetProfit)}`;
        }
    }
    renderOverviewCharts(overview);

    const activityCountEl = document.getElementById('recentActivityCount');
    const activityListEl = document.getElementById('recentActivityList');
    if (activityListEl && Array.isArray(overview.recentActivities)) {
        if (activityCountEl) activityCountEl.textContent = String(overview.recentActivities.length);
        if (!overview.recentActivities.length) {
            showEmpty(activityListEl, 'No recent activity recorded yet.');
        } else {
            activityListEl.replaceChildren();
            overview.recentActivities.forEach(entry => {
                const card = makeElement('article', 'admin-card');
                card.appendChild(makeElement('h3', '', `${entry.action} · ${entry.targetType} ${entry.targetId}`));
                card.appendChild(makeElement('p', '', `${entry.actorUsername} (${entry.actorRole}) · ${entry.createdAt}${entry.details ? ` · ${entry.details}` : ''}`));
                activityListEl.appendChild(card);
            });
        }
    }
}

async function loadRooms() {
    loadedRooms = await request('/api/admin/rooms');
    updateRoomForm(loadedRooms);
    const list = document.getElementById('roomList');
    if (!loadedRooms.length) return showEmpty(list, 'Set each room type’s rate, capacity and inventory to make it bookable.');
    list.replaceChildren();
    loadedRooms.forEach(room => {
        const card = makeElement('article', 'admin-card');
        card.appendChild(makeElement('h3', '', room.roomType));
        card.appendChild(makeElement('p', '', `${formatEtb(room.nightlyRate)} per night · Capacity ${room.capacity} · ${room.active ? 'Bookable' : 'Unavailable'}`));
        card.appendChild(makeElement('p', '', floors.map(floor => {
            const row = room.inventory.find(item => item.floor === floor);
            return `${floor}: ${row ? row.units : 0}`;
        }).join(' · ')));
        list.appendChild(card);
    });
}

document.getElementById('roomForm').addEventListener('submit', async event => {
    event.preventDefault();
    const message = document.getElementById('roomMessage');
    const inventory = Array.from(document.querySelectorAll('.admin-inventory'), input => ({
        floor: input.dataset.floor,
        units: Number(input.value)
    }));
    try {
        await request('/api/admin/rooms', {
            method: 'PUT',
            body: JSON.stringify({
                roomType: roomTypeSelect.value,
                nightlyRate: Number(document.getElementById('adminNightlyRate').value),
                capacity: Number(document.getElementById('adminCapacity').value),
                active: document.getElementById('adminRoomActive').value === 'true',
                inventory
            })
        });
        showMessage(message, 'Room rate and inventory saved.', false);
        await Promise.all([loadRooms(), loadOverview()]);
    } catch (error) {
        showMessage(message, error.message, true);
    }
});

function renderRoomAssignmentPicker(container, availableRooms, assignedRooms, requiredCount) {
    container.replaceChildren();
    if (!availableRooms.length) {
        container.appendChild(makeElement('p', 'admin-room-hint', 'No clean rooms are configured/available for this room type and floor yet.'));
        return () => undefined;
    }
    const hint = makeElement('p', 'admin-room-hint', `Select ${requiredCount} clean room(s):`);
    const group = makeElement('div', 'admin-room-picker');
    const selected = new Set(assignedRooms);
    availableRooms.forEach(room => {
        const label = makeElement('label', 'admin-room-chip');
        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.value = room.roomNumber;
        checkbox.checked = selected.has(room.roomNumber);
        label.append(checkbox, document.createTextNode(` ${room.roomNumber} (${room.housekeepingStatus})`));
        group.appendChild(label);
    });
    container.append(hint, group);
    return () => Array.from(group.querySelectorAll('input:checked'), input => input.value);
}

function buildBookingFilterQuery() {
    const params = new URLSearchParams();
    const searchEl = document.getElementById('bookingFilterSearch');
    const statusEl = document.getElementById('bookingFilterStatus');
    const roomTypeEl = document.getElementById('bookingFilterRoomType');
    const fromEl = document.getElementById('bookingFilterFrom');
    const toEl = document.getElementById('bookingFilterTo');
    if (searchEl && searchEl.value.trim()) params.set('search', searchEl.value.trim());
    if (statusEl && statusEl.value) params.set('status', statusEl.value);
    if (roomTypeEl && roomTypeEl.value) params.set('roomType', roomTypeEl.value);
    if (fromEl && fromEl.value) params.set('from', fromEl.value);
    if (toEl && toEl.value) params.set('to', toEl.value);
    return params.toString();
}

async function loadAvailabilityCalendar() {
    const container = document.getElementById('availabilityCalendarGrid');
    if (!container) return;
    const calFrom = document.getElementById('calendarFrom');
    const calTo = document.getElementById('calendarTo');
    const calType = document.getElementById('calendarRoomType');
    const params = new URLSearchParams();
    if (calFrom && calFrom.value) params.set('from', calFrom.value);
    if (calTo && calTo.value) params.set('to', calTo.value);
    if (calType && calType.value) params.set('roomType', calType.value);

    const calendar = await request(`/api/admin/rooms/availability-calendar?${params.toString()}`);
    if (!calendar.roomTypes || !calendar.roomTypes.length) {
        showEmpty(container, 'No configured room types match this availability filter.');
        return;
    }

    const table = document.createElement('table');
    table.className = 'admin-calendar-table';
    const thead = document.createElement('thead');
    const headRow = document.createElement('tr');
    headRow.appendChild(makeElement('th', '', 'Room type'));
    calendar.dates.forEach(date => {
        headRow.appendChild(makeElement('th', '', date.slice(5)));
    });
    thead.appendChild(headRow);
    table.appendChild(thead);

    const tbody = document.createElement('tbody');
    calendar.roomTypes.forEach(entry => {
        const row = document.createElement('tr');
        const label = entry.maintenanceOrInactiveUnits > 0
            ? `${entry.roomType} (${entry.maintenanceOrInactiveUnits} maint/off)`
            : entry.roomType;
        row.appendChild(makeElement('td', '', label));
        entry.days.forEach(day => {
            let stateClass = 'is-available';
            if (!entry.active || day.totalUnits === 0) {
                stateClass = 'is-closed';
            } else if (day.availableUnits === 0) {
                stateClass = 'is-full';
            } else if (day.availableUnits <= 1) {
                stateClass = 'is-low';
            }
            const cell = makeElement('td', `admin-calendar-cell ${stateClass}`, `${day.availableUnits} / ${day.totalUnits}`);
            cell.title = `${entry.roomType} on ${day.date}: ${day.availableUnits} available, ${day.bookedUnits} booked, ${day.totalUnits} operational`;
            row.appendChild(cell);
        });
        tbody.appendChild(row);
    });
    table.appendChild(tbody);
    container.replaceChildren(table);
}

async function loadBookings() {
    const filterQuery = buildBookingFilterQuery();
    const [bookings, cancellationRequests] = await Promise.all([
        request(filterQuery ? `/api/admin/bookings?${filterQuery}` : '/api/admin/bookings'),
        request('/api/admin/cancellation-requests')
    ]);
    const list = document.getElementById('bookingList');
    if (!bookings.length) {
        showEmpty(list, filterQuery ? 'No bookings match the selected filters.' : 'No room bookings have been received yet.');
    } else {
        list.replaceChildren();
        bookings.forEach(booking => {
            const card = makeElement('article', 'admin-card');
            card.appendChild(makeElement('h3', '', `${booking.bookingReference} · ${booking.customerName}`));
            card.appendChild(makeElement('p', '', `${booking.roomType} · ${booking.floor} · ${booking.roomCount} room(s)/bed(s) · ${booking.guests} guest(s)`));
            card.appendChild(makeElement('p', '', `${booking.checkIn} to ${booking.checkOut} · ${booking.nights} night(s) · ${formatEtb(booking.totalPrice)}`));
            card.appendChild(makeElement('p', '', `Phone: ${booking.phone} · Email: ${booking.email} · Payment: ${booking.paymentMethod}`));
            const assignedText = booking.assignedRooms.length
                ? booking.assignedRooms.join(', ')
                : 'Not assigned yet';
            card.appendChild(makeElement('p', '', `Assigned room(s): ${assignedText}`));
            if (booking.specialRequests) card.appendChild(makeElement('p', '', `Requests: ${booking.specialRequests}`));

            const roomBox = makeElement('div', 'admin-room-assignment');
            let readSelectedRooms = () => undefined;
            if (['pending', 'confirmed'].includes(booking.status)) {
                const loadRoomsBtn = makeElement('button', 'btn btn-outline', 'Select room number(s)');
                loadRoomsBtn.type = 'button';
                loadRoomsBtn.addEventListener('click', async () => {
                    loadRoomsBtn.disabled = true;
                    try {
                        const availableRooms = await request(`/api/admin/bookings/${encodeURIComponent(booking.bookingReference)}/available-rooms`);
                        readSelectedRooms = renderRoomAssignmentPicker(roomBox, availableRooms, booking.assignedRooms, booking.roomCount);
                    } catch (error) {
                        showMessage(dashboardMessage, error.message, true);
                    } finally {
                        loadRoomsBtn.disabled = false;
                    }
                });
                roomBox.appendChild(loadRoomsBtn);
            } else if (booking.status === 'checked_in' && booking.assignedRooms.length) {
                const transferBtn = makeElement('button', 'btn btn-outline', 'Transfer room');
                transferBtn.type = 'button';
                transferBtn.addEventListener('click', async () => {
                    transferBtn.disabled = true;
                    try {
                        const availableRooms = await request(`/api/admin/bookings/${encodeURIComponent(booking.bookingReference)}/available-rooms`);
                        const cleanTargets = availableRooms.filter(room => !booking.assignedRooms.includes(room.roomNumber));
                        if (!cleanTargets.length) {
                            roomBox.replaceChildren(makeElement('p', 'admin-room-hint', 'No other clean rooms are available on this floor for transfer.'));
                            return;
                        }
                        const form = makeElement('div', 'admin-inline-form');
                        const fromSelect = createSelect(booking.assignedRooms, booking.assignedRooms[0]);
                        const toSelect = createSelect(cleanTargets.map(r => r.roomNumber), cleanTargets[0].roomNumber);
                        const reasonInput = document.createElement('input');
                        reasonInput.type = 'text';
                        reasonInput.maxLength = 300;
                        reasonInput.placeholder = 'Transfer reason (optional)';
                        const confirmBtn = makeElement('button', 'btn btn-primary', 'Confirm transfer');
                        confirmBtn.type = 'button';
                        confirmBtn.addEventListener('click', async () => {
                            confirmBtn.disabled = true;
                            try {
                                await request(`/api/admin/bookings/${encodeURIComponent(booking.bookingReference)}/transfer`, {
                                    method: 'POST',
                                    body: JSON.stringify({
                                        fromRoomNumber: fromSelect.value,
                                        toRoomNumber: toSelect.value,
                                        reason: reasonInput.value.trim()
                                    })
                                });
                                showMessage(dashboardMessage, `Transferred ${booking.bookingReference} from ${fromSelect.value} to ${toSelect.value}.`, false);
                                await refreshOperationalPanels();
                            } catch (error) {
                                showMessage(dashboardMessage, error.message, true);
                            } finally {
                                confirmBtn.disabled = false;
                            }
                        });
                        form.append(fromSelect, document.createTextNode(' → '), toSelect, reasonInput, confirmBtn);
                        roomBox.replaceChildren(form);
                    } catch (error) {
                        showMessage(dashboardMessage, error.message, true);
                    } finally {
                        transferBtn.disabled = false;
                    }
                });
                roomBox.appendChild(transferBtn);
            }
            card.appendChild(roomBox);

            const actions = makeElement('div', 'admin-card-actions');
            const status = createSelect(
                ['pending', 'confirmed', 'checked_in', 'checked_out', 'no_show', 'cancelled', 'rejected'],
                booking.status
            );
            const payment = createSelect(['pending', 'paid', 'refunded'], booking.paymentStatus);
            const save = makeElement('button', 'btn btn-primary', 'Save status');
            save.type = 'button';
            save.addEventListener('click', async () => {
                save.disabled = true;
                try {
                    const payload = { status: status.value, paymentStatus: payment.value };
                    const chosenRooms = readSelectedRooms();
                    if (chosenRooms !== undefined) {
                        payload.roomNumbers = chosenRooms;
                    }
                    await request(`/api/admin/bookings/${encodeURIComponent(booking.bookingReference)}`, {
                        method: 'PATCH',
                        body: JSON.stringify(payload)
                    });
                    showMessage(dashboardMessage, 'Booking updated.', false);
                    await refreshOperationalPanels();
                } catch (error) {
                    showMessage(dashboardMessage, error.message, true);
                } finally {
                    save.disabled = false;
                }
            });
            const invoiceBtn = makeElement('button', 'btn btn-outline', 'Invoice');
            invoiceBtn.type = 'button';
            invoiceBtn.addEventListener('click', () => openBookingInvoice(booking.bookingReference));
            actions.append(status, payment, save, invoiceBtn);
            card.appendChild(actions);
            list.appendChild(card);
        });
    }

    const requestList = document.getElementById('cancellationRequestList');
    if (!cancellationRequests.length) {
        showEmpty(requestList, 'No cancellation requests are awaiting review.');
        return;
    }
    requestList.replaceChildren();
    cancellationRequests.forEach(cancellation => {
        const card = makeElement('article', 'admin-card');
        card.appendChild(makeElement('h3', '', `${cancellation.bookingReference} · ${cancellation.customerName}`));
        card.appendChild(makeElement('p', '', `${cancellation.roomType} · ${cancellation.checkIn} to ${cancellation.checkOut} · Current booking: ${cancellation.bookingStatus}`));
        card.appendChild(makeElement('p', '', `Phone: ${cancellation.phone} · Requested: ${cancellation.requestedAt}`));
        if (cancellation.reason) card.appendChild(makeElement('p', '', `Reason: ${cancellation.reason}`));
        const actions = makeElement('div', 'admin-card-actions');
        ['approved', 'rejected'].forEach(decision => {
            const button = makeElement(
                'button',
                decision === 'approved' ? 'btn btn-primary' : 'btn btn-outline',
                decision === 'approved' ? 'Approve cancellation' : 'Reject request'
            );
            button.type = 'button';
            button.addEventListener('click', async () => {
                button.disabled = true;
                try {
                    await request(`/api/admin/cancellation-requests/${cancellation.requestId}`, {
                        method: 'PATCH',
                        body: JSON.stringify({ status: decision })
                    });
                    showMessage(dashboardMessage, `Cancellation request ${decision}.`, false);
                    await refreshOperationalPanels();
                } catch (error) {
                    showMessage(dashboardMessage, error.message, true);
                } finally {
                    button.disabled = false;
                }
            });
            actions.appendChild(button);
        });
        card.appendChild(actions);
        requestList.appendChild(card);
    });
}

const availabilityCalendarForm = document.getElementById('availabilityCalendarForm');
if (availabilityCalendarForm) {
    availabilityCalendarForm.addEventListener('submit', async event => {
        event.preventDefault();
        try {
            await loadAvailabilityCalendar();
            showMessage(dashboardMessage, '', false);
        } catch (error) {
            showMessage(dashboardMessage, error.message, true);
        }
    });
}

const bookingFilterForm = document.getElementById('bookingFilterForm');
if (bookingFilterForm) {
    bookingFilterForm.addEventListener('submit', async event => {
        event.preventDefault();
        try {
            await loadBookings();
            showMessage(dashboardMessage, '', false);
        } catch (error) {
            showMessage(dashboardMessage, error.message, true);
        }
    });
}

const bookingFilterReset = document.getElementById('bookingFilterReset');
if (bookingFilterReset && bookingFilterForm) {
    bookingFilterReset.addEventListener('click', async () => {
        bookingFilterForm.reset();
        try {
            await loadBookings();
            showMessage(dashboardMessage, '', false);
        } catch (error) {
            showMessage(dashboardMessage, error.message, true);
        }
    });
}

function renderHousekeepingList() {
    const list = document.getElementById('housekeepingList');
    const floorFilter = document.getElementById('hkFilterFloor').value;
    const statusFilter = document.getElementById('hkFilterStatus').value;
    const filtered = loadedRoomUnits.filter(room =>
        (!floorFilter || room.floor === floorFilter) &&
        (!statusFilter || room.housekeepingStatus === statusFilter)
    );
    if (!filtered.length) {
        showEmpty(list, loadedRoomUnits.length ? 'No rooms match the selected housekeeping filters.' : 'No individual room numbers have been configured yet.');
        return;
    }
    list.replaceChildren();
    const allowedStatuses = hasRole('reception')
        ? ['clean', 'dirty', 'cleaning', 'inspecting']
        : housekeepingStatuses;

    filtered.forEach(room => {
        const card = makeElement('article', 'admin-card');
        const occupancy = room.occupiedByReference
            ? `Occupied by ${room.occupiedByGuest} (${room.occupiedByReference})`
            : 'Vacant';
        card.appendChild(makeElement('h3', '', `Room ${room.roomNumber} · ${room.roomType}`));
        card.appendChild(makeElement('p', '', `${room.floor} · ${occupancy} · ${room.active ? 'Active' : 'Inactive'}`));

        const badge = makeElement('span', `admin-status-badge is-${room.housekeepingStatus}`, room.housekeepingStatus.toUpperCase());
        const statusRow = makeElement('p', '');
        statusRow.append('Housekeeping: ', badge);
        card.appendChild(statusRow);

        const controls = makeElement('div', 'admin-inline-form');
        const statusSelect = createSelect(allowedStatuses, room.housekeepingStatus);
        const assignedInput = document.createElement('input');
        assignedInput.type = 'text';
        assignedInput.maxLength = 80;
        assignedInput.placeholder = 'Housekeeper name';
        assignedInput.value = room.assignedTo || '';

        const notesInput = document.createElement('input');
        notesInput.type = 'text';
        notesInput.maxLength = 500;
        notesInput.placeholder = 'Cleaning or maintenance note';
        notesInput.value = room.notes || '';

        const saveBtn = makeElement('button', 'btn btn-primary', 'Update');
        saveBtn.type = 'button';
        saveBtn.addEventListener('click', async () => {
            saveBtn.disabled = true;
            try {
                await request(`/api/admin/housekeeping/${room.id}`, {
                    method: 'PATCH',
                    body: JSON.stringify({
                        housekeepingStatus: statusSelect.value,
                        assignedTo: assignedInput.value.trim(),
                        notes: notesInput.value.trim()
                    })
                });
                showMessage(dashboardMessage, `Room ${room.roomNumber} housekeeping updated.`, false);
                await refreshOperationalPanels();
            } catch (error) {
                showMessage(dashboardMessage, error.message, true);
            } finally {
                saveBtn.disabled = false;
            }
        });
        controls.append(statusSelect, assignedInput, notesInput, saveBtn);
        if (room.housekeepingStatus !== 'clean' && room.housekeepingStatus !== 'maintenance') {
            const cleanBtn = makeElement('button', 'btn btn-outline', 'Mark clean');
            cleanBtn.type = 'button';
            cleanBtn.addEventListener('click', async () => {
                cleanBtn.disabled = true;
                try {
                    await request(`/api/admin/housekeeping/${room.id}`, {
                        method: 'PATCH',
                        body: JSON.stringify({
                            housekeepingStatus: 'clean',
                            assignedTo: assignedInput.value.trim(),
                            notes: notesInput.value.trim()
                        })
                    });
                    showMessage(dashboardMessage, `Room ${room.roomNumber} marked clean.`, false);
                    await refreshOperationalPanels();
                } catch (error) {
                    showMessage(dashboardMessage, error.message, true);
                } finally {
                    cleanBtn.disabled = false;
                }
            });
            controls.appendChild(cleanBtn);
        }
        card.appendChild(controls);
        list.appendChild(card);
    });
}

function renderRoomUnitsList() {
    const list = document.getElementById('roomUnitList');
    const editSelect = document.getElementById('roomUnitId');
    const selectedId = editSelect.value;
    editSelect.replaceChildren();
    const newOption = document.createElement('option');
    newOption.value = '';
    newOption.textContent = 'Add a new room';
    editSelect.appendChild(newOption);

    loadedRoomUnits.forEach(room => {
        const option = document.createElement('option');
        option.value = String(room.id);
        option.textContent = `${room.roomNumber} (${room.roomType} · ${room.floor})`;
        editSelect.appendChild(option);
    });
    editSelect.value = loadedRoomUnits.some(room => String(room.id) === selectedId) ? selectedId : '';

    if (!loadedRoomUnits.length) {
        showEmpty(list, 'No room numbers added yet. Configure a room type rate first, then add rooms like 101, 102.');
        return;
    }
    list.replaceChildren();
    loadedRoomUnits.forEach(room => {
        const card = makeElement('article', 'admin-card');
        card.appendChild(makeElement('h3', '', `Room ${room.roomNumber} · ${room.roomType}`));
        card.appendChild(makeElement('p', '', `${room.floor} · ${room.housekeepingStatus} · ${room.active ? 'Active' : 'Inactive'}`));
        if (room.occupiedByReference) {
            card.appendChild(makeElement('p', '', `Occupied by ${room.occupiedByGuest} (${room.occupiedByReference})`));
        }
        if (room.assignedTo || room.notes) {
            card.appendChild(makeElement('p', '', `${room.assignedTo ? `Staff: ${room.assignedTo}` : ''}${room.assignedTo && room.notes ? ' · ' : ''}${room.notes || ''}`));
        }
        const actions = makeElement('div', 'admin-card-actions');
        const editBtn = makeElement('button', 'btn btn-outline', 'Edit room');
        editBtn.type = 'button';
        editBtn.addEventListener('click', () => {
            editSelect.value = String(room.id);
            editSelect.dispatchEvent(new Event('change'));
            document.getElementById('roomUnitFormTitle').scrollIntoView({ behavior: 'smooth', block: 'center' });
        });
        actions.appendChild(editBtn);
        card.appendChild(actions);
        list.appendChild(card);
    });
}

async function loadRoomUnits() {
    loadedRoomUnits = await request('/api/admin/room-units');
    renderHousekeepingList();
    populateHousekeepingTaskFormOptions();
    if (hasRole('manager')) {
        renderRoomUnitsList();
    }
}

function populateHousekeepingTaskFormOptions() {
    const roomSelect = document.getElementById('hkTaskRoomId');
    if (roomSelect) {
        const previousRoom = roomSelect.value;
        roomSelect.replaceChildren();
        if (!loadedRoomUnits.length) {
            const opt = document.createElement('option');
            opt.value = '';
            opt.textContent = 'Configure rooms first';
            roomSelect.appendChild(opt);
        } else {
            loadedRoomUnits.forEach(room => {
                const opt = document.createElement('option');
                opt.value = String(room.id);
                opt.textContent = `Room ${room.roomNumber} (${room.roomType} · ${room.floor} · ${room.housekeepingStatus})`;
                roomSelect.appendChild(opt);
            });
            if (loadedRoomUnits.some(r => String(r.id) === previousRoom)) {
                roomSelect.value = previousRoom;
            }
        }
    }

    const staffSelect = document.getElementById('hkTaskStaffId');
    if (staffSelect) {
        const previousStaff = staffSelect.value;
        staffSelect.replaceChildren();
        const emptyOpt = document.createElement('option');
        emptyOpt.value = '';
        emptyOpt.textContent = 'Unassigned';
        staffSelect.appendChild(emptyOpt);
        loadedHousekeepingStaff.forEach(member => {
            const opt = document.createElement('option');
            opt.value = String(member.id);
            opt.textContent = `${member.fullName} (${member.role})`;
            staffSelect.appendChild(opt);
        });
        if (loadedHousekeepingStaff.some(s => String(s.id) === previousStaff)) {
            staffSelect.value = previousStaff;
        }
    }

    const inspectionRoomSelect = document.getElementById('hkInspectionRoomId');
    if (inspectionRoomSelect) {
        const previousInspRoom = inspectionRoomSelect.value;
        inspectionRoomSelect.replaceChildren();
        loadedRoomUnits.forEach(room => {
            const opt = document.createElement('option');
            opt.value = String(room.id);
            opt.textContent = `Room ${room.roomNumber} (${room.roomType} · ${room.housekeepingStatus})`;
            inspectionRoomSelect.appendChild(opt);
        });
        if (loadedRoomUnits.some(r => String(r.id) === previousInspRoom)) {
            inspectionRoomSelect.value = previousInspRoom;
        }
    }
}

function renderHousekeepingTasks() {
    const list = document.getElementById('hkTaskList');
    const summary = document.getElementById('hkTaskQueueSummary');
    if (!list) return;
    const statusFilter = document.getElementById('hkTaskFilterStatus').value;
    const priorityFilter = document.getElementById('hkTaskFilterPriority').value;

    const counts = { pending: 0, in_progress: 0, awaiting_inspection: 0, completed: 0 };
    loadedHousekeepingTasks.forEach(t => {
        if (counts[t.status] !== undefined) counts[t.status] += 1;
    });
    if (summary) {
        summary.textContent = `Pending: ${counts.pending} · In progress: ${counts.in_progress} · Awaiting inspection: ${counts.awaiting_inspection} · Completed: ${counts.completed}`;
    }

    const filtered = loadedHousekeepingTasks.filter(task =>
        (!statusFilter || task.status === statusFilter) &&
        (!priorityFilter || task.priority === priorityFilter)
    );
    if (!filtered.length) {
        showEmpty(list, loadedHousekeepingTasks.length ? 'No housekeeping tasks match the selected filters.' : 'No housekeeping tasks scheduled yet. Check-outs automatically create high-priority turnover tasks.');
        return;
    }

    list.replaceChildren();
    const canApproveClean = hasRole('manager', 'housekeeping');
    const isTerminal = status => status === 'completed' || status === 'cancelled';

    filtered.forEach(task => {
        const card = makeElement('article', 'admin-card');
        card.appendChild(makeElement('h3', '', `Room ${task.roomNumber} · ${task.taskType.replace('_', ' ')} (${task.priority.toUpperCase()})`));
        card.appendChild(makeElement('p', '', `${task.floor} · ${task.roomType}${task.bookingReference ? ` · Booking ${task.bookingReference}` : ''}${task.dueDate ? ` · Due ${task.dueDate}` : ''}`));

        const badgeClass = task.status === 'completed'
            ? 'clean'
            : task.status === 'awaiting_inspection'
                ? 'inspecting'
                : task.status === 'cancelled'
                    ? 'maintenance'
                    : 'dirty';
        const statusRow = makeElement('p', '');
        statusRow.append('Task status: ', makeElement('span', `admin-status-badge is-${badgeClass}`, task.status.replace('_', ' ').toUpperCase()));
        if (task.assignedName) {
            statusRow.append(` · Assigned to: ${task.assignedName}`);
        }
        if (task.inspectedBy) {
            statusRow.append(` · Inspected by: ${task.inspectedBy}`);
        }
        card.appendChild(statusRow);
        if (task.startedAt || task.completedAt) {
            card.appendChild(makeElement('p', '', `${task.startedAt ? `Started: ${task.startedAt}` : ''}${task.startedAt && task.completedAt ? ' · ' : ''}${task.completedAt ? `Completed: ${task.completedAt}` : ''}`));
        }

        const checklistBoxes = [];
        if (task.checklist && task.checklist.length) {
            const group = makeElement('div', 'admin-room-picker');
            task.checklist.forEach(item => {
                const label = makeElement('label', 'admin-room-chip');
                const cb = document.createElement('input');
                cb.type = 'checkbox';
                cb.checked = Boolean(item.done);
                cb.disabled = isTerminal(task.status);
                checklistBoxes.push({ checkbox: cb, key: item.key, label: item.label });
                label.append(cb, document.createTextNode(` ${item.label}`));
                group.appendChild(label);
            });
            card.appendChild(group);
        }

        const readChecklist = (forceAllDone = false) => checklistBoxes.map(entry => ({
            key: entry.key,
            label: entry.label,
            done: forceAllDone ? true : entry.checkbox.checked
        }));

        if (!isTerminal(task.status)) {
            const controls = makeElement('div', 'admin-inline-form');
            const staffAssignSelect = document.createElement('select');
            const blankOpt = document.createElement('option');
            blankOpt.value = '';
            blankOpt.textContent = 'Unassigned';
            staffAssignSelect.appendChild(blankOpt);
            loadedHousekeepingStaff.forEach(member => {
                const opt = document.createElement('option');
                opt.value = String(member.id);
                opt.textContent = member.fullName;
                if (task.assignedStaffId && Number(task.assignedStaffId) === member.id) {
                    opt.selected = true;
                }
                staffAssignSelect.appendChild(opt);
            });

            const notesInput = document.createElement('input');
            notesInput.type = 'text';
            notesInput.maxLength = 500;
            notesInput.placeholder = 'Task notes';
            notesInput.value = task.notes || '';

            const sendUpdate = async (nextStatus, forceChecklistDone = false) => {
                const payload = {
                    status: nextStatus,
                    assignedStaffId: staffAssignSelect.value ? Number(staffAssignSelect.value) : null,
                    checklist: readChecklist(forceChecklistDone),
                    notes: notesInput.value.trim()
                };
                if (!payload.assignedStaffId && task.assignedName && !staffAssignSelect.value) {
                    payload.assignedName = task.assignedName;
                }
                try {
                    await request(`/api/admin/housekeeping/tasks/${task.id}`, {
                        method: 'PATCH',
                        body: JSON.stringify(payload)
                    });
                    showMessage(dashboardMessage, `Housekeeping task #${task.id} updated (${nextStatus.replace('_', ' ')}).`, false);
                    await refreshOperationalPanels();
                } catch (error) {
                    showMessage(dashboardMessage, error.message, true);
                }
            };

            const saveBtn = makeElement('button', 'btn btn-outline', 'Save checklist');
            saveBtn.type = 'button';
            saveBtn.addEventListener('click', () => sendUpdate(task.status, false));
            controls.append(staffAssignSelect, notesInput, saveBtn);

            if (task.status === 'pending') {
                const startBtn = makeElement('button', 'btn btn-outline', 'Start cleaning');
                startBtn.type = 'button';
                startBtn.addEventListener('click', () => sendUpdate('in_progress', false));
                controls.appendChild(startBtn);
            }
            if (task.status === 'pending' || task.status === 'in_progress') {
                const inspectBtn = makeElement('button', 'btn btn-outline', 'Send to inspection');
                inspectBtn.type = 'button';
                inspectBtn.addEventListener('click', () => sendUpdate('awaiting_inspection', false));
                controls.appendChild(inspectBtn);
            }
            if (canApproveClean) {
                const completeBtn = makeElement('button', 'btn btn-primary', 'Approve clean');
                completeBtn.type = 'button';
                completeBtn.addEventListener('click', () => sendUpdate('completed', true));
                controls.appendChild(completeBtn);
            }
            const cancelBtn = makeElement('button', 'btn btn-outline', 'Cancel');
            cancelBtn.type = 'button';
            cancelBtn.addEventListener('click', () => sendUpdate('cancelled', false));
            controls.appendChild(cancelBtn);
            card.appendChild(controls);
        } else if (task.notes) {
            card.appendChild(makeElement('p', '', `Notes: ${task.notes}`));
        }

        list.appendChild(card);
    });
}

function renderHousekeepingLogs() {
    const list = document.getElementById('hkLogList');
    if (!list) return;
    if (!loadedHousekeepingLogs.length) {
        showEmpty(list, 'No room turnaround or housekeeping logs recorded yet.');
        return;
    }
    list.replaceChildren();
    loadedHousekeepingLogs.slice(0, 30).forEach(entry => {
        const card = makeElement('article', 'admin-card');
        const transition = entry.previousStatus
            ? `${entry.previousStatus} → ${entry.nextStatus}`
            : `→ ${entry.nextStatus}`;
        card.appendChild(makeElement('h3', '', `Room ${entry.roomNumber} (${entry.floor}) · ${transition}`));
        card.appendChild(makeElement('p', '', `${entry.createdAt} · By ${entry.changedBy || 'staff'}${entry.taskId ? ` · Task #${entry.taskId}` : ''}`));
        if (entry.notes) card.appendChild(makeElement('p', '', entry.notes));
        list.appendChild(card);
    });
}

function renderHousekeepingInspections() {
    const list = document.getElementById('hkInspectionList');
    if (!list) return;
    if (!loadedHousekeepingInspections.length) {
        showEmpty(list, 'No room inspections recorded yet.');
        return;
    }
    list.replaceChildren();
    loadedHousekeepingInspections.slice(0, 30).forEach(entry => {
        const card = makeElement('article', 'admin-card');
        card.appendChild(makeElement('h3', '', `Room ${entry.roomNumber} (${entry.floor}) · ${entry.result.toUpperCase()}${entry.score ? ` · ${entry.score}/5` : ''}`));
        card.appendChild(makeElement('p', '', `${entry.inspectedAt} · Inspector: ${entry.inspectorUsername}${entry.taskId ? ` · Task #${entry.taskId}` : ''}`));
        if (entry.notes) card.appendChild(makeElement('p', '', entry.notes));
        list.appendChild(card);
    });
}

async function loadAdvancedHousekeeping() {
    const [staff, tasks, logs, inspections] = await Promise.all([
        request('/api/admin/housekeeping/staff'),
        request('/api/admin/housekeeping/tasks'),
        request('/api/admin/housekeeping/logs'),
        request('/api/admin/housekeeping/inspections')
    ]);
    loadedHousekeepingStaff = staff;
    loadedHousekeepingTasks = tasks;
    loadedHousekeepingLogs = logs;
    loadedHousekeepingInspections = inspections;
    populateHousekeepingTaskFormOptions();
    renderHousekeepingTasks();
    renderHousekeepingInspections();
    renderHousekeepingLogs();
}

const hkInspectionForm = document.getElementById('hkInspectionForm');
if (hkInspectionForm) {
    hkInspectionForm.addEventListener('submit', async event => {
        event.preventDefault();
        const form = event.currentTarget;
        const values = new FormData(form);
        const message = document.getElementById('hkInspectionMessage');
        try {
            const scoreVal = values.get('score');
            await request('/api/admin/housekeeping/inspections', {
                method: 'POST',
                body: JSON.stringify({
                    roomId: Number(values.get('roomId')),
                    result: values.get('result'),
                    score: scoreVal ? Number(scoreVal) : null,
                    notes: String(values.get('notes') || '').trim()
                })
            });
            form.reset();
            showMessage(message, 'Room inspection saved and housekeeping status synchronized.', false);
            await refreshOperationalPanels();
        } catch (error) {
            showMessage(message, error.message, true);
        }
    });
}

document.getElementById('hkFilterFloor').addEventListener('change', renderHousekeepingList);
document.getElementById('hkFilterStatus').addEventListener('change', renderHousekeepingList);
document.getElementById('hkTaskFilterStatus').addEventListener('change', renderHousekeepingTasks);
document.getElementById('hkTaskFilterPriority').addEventListener('change', renderHousekeepingTasks);

document.getElementById('hkTaskForm').addEventListener('submit', async event => {
    event.preventDefault();
    const form = event.currentTarget;
    const values = new FormData(form);
    const message = document.getElementById('hkTaskMessage');
    try {
        await request('/api/admin/housekeeping/tasks', {
            method: 'POST',
            body: JSON.stringify({
                roomId: Number(values.get('roomId')),
                taskType: values.get('taskType'),
                priority: values.get('priority'),
                assignedStaffId: values.get('assignedStaffId') ? Number(values.get('assignedStaffId')) : null,
                dueDate: values.get('dueDate'),
                notes: values.get('notes').trim()
            })
        });
        form.reset();
        initDefaultDates();
        showMessage(message, 'Housekeeping task scheduled.', false);
        await refreshOperationalPanels();
    } catch (error) {
        showMessage(message, error.message, true);
    }
});

document.getElementById('roomUnitId').addEventListener('change', event => {
    const id = event.currentTarget.value;
    const form = document.getElementById('roomUnitForm');
    const room = loadedRoomUnits.find(entry => String(entry.id) === id);
    document.getElementById('roomUnitFormTitle').textContent =
        room ? `Edit room ${room.roomNumber}` : 'Add individual room number';
    document.getElementById('roomUnitSubmit').textContent = room ? 'Save room changes' : 'Add room';
    if (!room) {
        form.reset();
        event.currentTarget.value = '';
        return;
    }
    form.elements.roomNumber.value = room.roomNumber;
    form.elements.roomType.value = room.roomType;
    form.elements.floor.value = room.floor;
    form.elements.housekeepingStatus.value = room.housekeepingStatus;
    form.elements.active.value = String(room.active);
    form.elements.assignedTo.value = room.assignedTo || '';
    form.elements.notes.value = room.notes || '';
});

document.getElementById('roomUnitForm').addEventListener('submit', async event => {
    event.preventDefault();
    const form = event.currentTarget;
    const values = new FormData(form);
    const message = document.getElementById('roomUnitMessage');
    const id = values.get('roomUnitId');
    try {
        await request(id ? `/api/admin/room-units/${id}` : '/api/admin/room-units', {
            method: id ? 'PUT' : 'POST',
            body: JSON.stringify({
                roomNumber: values.get('roomNumber').trim(),
                roomType: values.get('roomType'),
                floor: values.get('floor'),
                housekeepingStatus: values.get('housekeepingStatus'),
                active: values.get('active') === 'true',
                assignedTo: values.get('assignedTo').trim(),
                notes: values.get('notes').trim()
            })
        });
        form.reset();
        document.getElementById('roomUnitId').value = '';
        document.getElementById('roomUnitFormTitle').textContent = 'Add individual room number';
        document.getElementById('roomUnitSubmit').textContent = 'Add room';
        showMessage(message, id ? 'Room updated and floor inventory synced.' : 'Room added and floor inventory synced.', false);
        await refreshOperationalPanels();
    } catch (error) {
        showMessage(message, error.message, true);
    }
});

async function loadMenu() {
    const [items, categories] = await Promise.all([
        request('/api/admin/menu'),
        request('/api/admin/menu/categories')
    ]);
    loadedMenuItems = items;
    loadedMenuCategories = categories;
    renderMenuCategories();
    const list = document.getElementById('menuList');
    const editSelect = document.getElementById('menuItemId');
    const categorySelect = document.querySelector('#menuForm [name="category"]');
    const selectedId = editSelect.value;
    const selectedCategory = categorySelect.value;
    editSelect.replaceChildren();
    const newOption = document.createElement('option');
    newOption.value = '';
    newOption.textContent = 'Add a new item';
    editSelect.appendChild(newOption);
    categorySelect.replaceChildren();
    categories.filter(category => category.active).forEach(category => {
        const option = document.createElement('option');
        option.value = category.name;
        option.textContent = category.name;
        categorySelect.appendChild(option);
    });
    items.forEach(item => {
        const option = document.createElement('option');
        option.value = String(item.id);
        option.textContent = `${item.name} (${item.type})`;
        editSelect.appendChild(option);
    });
    editSelect.value = items.some(item => String(item.id) === selectedId) ? selectedId : '';
    categorySelect.value = categories.some(category =>
        category.active && category.name === selectedCategory
    ) ? selectedCategory : (categorySelect.options[0]?.value || '');
    if (!items.length) return showEmpty(list, 'No menu items have been added yet.');
    list.replaceChildren();
    items.forEach(item => {
        const card = makeElement('article', 'admin-card');
        card.appendChild(makeElement('h3', '', `${item.name} · ${formatMenuEtb(item.price)}`));
        card.appendChild(makeElement('p', '', `${item.type === 'food' ? 'Food' : 'Drink'} · ${item.category} · ${item.active ? 'Active' : 'Inactive'} · ${item.available ? 'Available' : 'Unavailable'}${item.isDemo ? ' · DEMO' : ''}`));
        card.appendChild(makeElement('p', '', item.description));
        const actions = makeElement('div', 'admin-card-actions');
        if (hasRole('manager')) {
            const edit = makeElement('button', 'btn btn-outline', 'Edit details');
            edit.type = 'button';
            edit.addEventListener('click', () => {
                editSelect.value = String(item.id);
                editSelect.dispatchEvent(new Event('change'));
                document.getElementById('menuFormTitle').scrollIntoView({ behavior: 'smooth', block: 'center' });
            });
            const remove = makeElement('button', 'btn btn-outline', 'Delete / archive');
            remove.type = 'button';
            remove.addEventListener('click', async () => {
                if (!(await openAdminConfirmDialog(`Delete ${item.name}? Items with order history will be archived instead.`, 'Delete Menu Item', 'Delete / Archive'))) return;
                remove.disabled = true;
                try {
                    const result = await request(`/api/admin/menu/${item.id}`, { method: 'DELETE' });
                    showMessage(
                        dashboardMessage,
                        result.archived ? 'Item has order history and was safely archived.' : 'Menu item deleted.',
                        false
                    );
                    await loadMenu();
                } catch (error) {
                    showMessage(dashboardMessage, error.message, true);
                    remove.disabled = false;
                }
            });
            actions.append(edit, remove);
        }
        const toggleActive = makeElement('button', 'btn btn-outline', item.active ? 'Deactivate' : 'Activate');
        toggleActive.type = 'button';
        toggleActive.addEventListener('click', async () => {
            toggleActive.disabled = true;
            try {
                await request(`/api/admin/menu/${item.id}`, {
                    method: 'PATCH',
                    body: JSON.stringify({ active: !item.active })
                });
                await loadMenu();
            } catch (error) {
                showMessage(dashboardMessage, error.message, true);
                toggleActive.disabled = false;
            }
        });
        const toggleAvailability = makeElement('button', 'btn btn-outline', item.available ? 'Mark unavailable' : 'Mark available');
        toggleAvailability.type = 'button';
        toggleAvailability.addEventListener('click', async () => {
            toggleAvailability.disabled = true;
            try {
                await request(`/api/admin/menu/${item.id}`, {
                    method: 'PATCH',
                    body: JSON.stringify({ available: !item.available })
                });
                await loadMenu();
            } catch (error) {
                showMessage(dashboardMessage, error.message, true);
                toggleAvailability.disabled = false;
            }
        });
        actions.append(toggleActive, toggleAvailability);
        card.appendChild(actions);
        list.appendChild(card);
    });
}

function formatMenuEtb(value) {
    return `${new Intl.NumberFormat('en', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2
    }).format(Number(value))} ETB`;
}

function renderMenuCategories() {
    const list = document.getElementById('menuCategoryList');
    if (!loadedMenuCategories.length) return showEmpty(list, 'No menu categories have been configured.');
    list.replaceChildren();
    loadedMenuCategories.forEach(category => {
        const card = makeElement('article', 'admin-card');
        card.appendChild(makeElement('h3', '', `${category.name} · ${category.itemCount} item(s)`));
        card.appendChild(makeElement('p', '', category.active ? 'Active category' : 'Inactive category'));
        const actions = makeElement('div', 'admin-card-actions');
        const name = document.createElement('input');
        name.type = 'text';
        name.value = category.name;
        name.maxLength = 60;
        name.setAttribute('aria-label', `Rename ${category.name}`);
        const save = makeElement('button', 'btn btn-outline', 'Save name');
        save.type = 'button';
        save.addEventListener('click', async () => {
            save.disabled = true;
            try {
                await request(`/api/admin/menu/categories/${category.id}`, {
                    method: 'PUT',
                    body: JSON.stringify({ name: name.value.trim() })
                });
                await loadMenu();
            } catch (error) {
                showMessage(dashboardMessage, error.message, true);
                save.disabled = false;
            }
        });
        const toggle = makeElement('button', 'btn btn-outline', category.active ? 'Deactivate' : 'Activate');
        toggle.type = 'button';
        toggle.addEventListener('click', async () => {
            toggle.disabled = true;
            try {
                await request(`/api/admin/menu/categories/${category.id}`, {
                    method: 'PATCH',
                    body: JSON.stringify({ active: !category.active })
                });
                await loadMenu();
            } catch (error) {
                showMessage(dashboardMessage, error.message, true);
                toggle.disabled = false;
            }
        });
        const remove = makeElement('button', 'btn btn-outline', 'Delete');
        remove.type = 'button';
        remove.disabled = category.itemCount > 0;
        remove.title = remove.disabled ? 'Move or delete its menu items first.' : 'Delete unused category';
        remove.addEventListener('click', async () => {
            if (!(await openAdminConfirmDialog(`Delete the unused ${category.name} category?`, 'Delete Menu Category', 'Delete'))) return;
            try {
                await request(`/api/admin/menu/categories/${category.id}`, { method: 'DELETE' });
                await loadMenu();
            } catch (error) {
                showMessage(dashboardMessage, error.message, true);
            }
        });
        actions.append(name, save, toggle, remove);
        card.appendChild(actions);
        list.appendChild(card);
    });
}

document.getElementById('menuItemId').addEventListener('change', event => {
    const id = event.currentTarget.value;
    const form = document.getElementById('menuForm');
    const item = loadedMenuItems.find(entry => String(entry.id) === id);
    document.getElementById('menuFormTitle').textContent =
        item ? 'Edit restaurant food or drink' : 'Add restaurant food or drink';
    document.getElementById('menuSubmit').textContent = item ? 'Save menu changes' : 'Add menu item';
    if (!item) {
        form.reset();
        event.currentTarget.value = '';
        renderMenuPreview();
        return;
    }
    form.elements.type.value = item.type;
    form.elements.name.value = item.name;
    form.elements.category.value = item.category;
    form.elements.price.value = item.price;
    form.elements.image.value = item.image;
    form.elements.description.value = item.description;
    form.elements.active.value = String(item.active);
    form.elements.available.value = String(item.available);
    renderMenuPreview();
});

const menuForm = document.getElementById('menuForm');
const menuPreviewImage = document.getElementById('menuPreviewImage');
let menuPreviewObjectUrl = '';

function renderMenuPreview() {
    if (!menuForm) return;
    const values = new FormData(menuForm);
    document.getElementById('menuPreviewName').textContent =
        String(values.get('name') || '').trim() || 'New menu item';
    document.getElementById('menuPreviewDescription').textContent =
        String(values.get('description') || '').trim() || 'Your description will appear here.';
    const price = Number(values.get('price'));
    document.getElementById('menuPreviewPrice').textContent =
        Number.isFinite(price) && price > 0 ? formatMenuEtb(price) : '0.00 ETB';
    document.getElementById('menuPreviewCategory').textContent =
        String(values.get('category') || '');
    const file = document.getElementById('menuImageUpload').files[0];
    if (menuPreviewObjectUrl) {
        URL.revokeObjectURL(menuPreviewObjectUrl);
        menuPreviewObjectUrl = '';
    }
    const imagePath = file ? (menuPreviewObjectUrl = URL.createObjectURL(file)) : String(values.get('image') || '').trim();
    if (imagePath) {
        menuPreviewImage.src = imagePath;
        menuPreviewImage.alt = document.getElementById('menuPreviewName').textContent;
        menuPreviewImage.hidden = false;
        menuPreviewImage.onerror = () => { menuPreviewImage.hidden = true; };
    } else {
        menuPreviewImage.removeAttribute('src');
        menuPreviewImage.hidden = true;
    }
}

menuForm.addEventListener('input', renderMenuPreview);
menuForm.addEventListener('change', renderMenuPreview);

async function uploadMenuImage(file) {
    const response = await fetch('/api/admin/menu/images', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': file.type },
        body: file
    });
    const text = await response.text();
    let result;
    try {
        result = text ? JSON.parse(text) : {};
    } catch (error) {
        throw new Error('The image upload response was invalid.');
    }
    if (!response.ok) throw new Error(result.error || `Image upload failed (${response.status}).`);
    return result.image;
}

document.getElementById('menuForm').addEventListener('submit', async event => {
    event.preventDefault();
    const form = event.currentTarget;
    const values = new FormData(form);
    const message = document.getElementById('menuMessage');
    try {
        const id = values.get('menuItemId');
        const file = document.getElementById('menuImageUpload').files[0];
        const image = file ? await uploadMenuImage(file) : String(values.get('image') || '').trim();
        await request(id ? `/api/admin/menu/${id}` : '/api/admin/menu', {
            method: id ? 'PUT' : 'POST',
            body: JSON.stringify({
                type: values.get('type'),
                name: values.get('name').trim(),
                description: values.get('description').trim(),
                category: values.get('category'),
                price: Number(values.get('price')),
                image,
                active: values.get('active') === 'true',
                available: values.get('available') === 'true'
            })
        });
        form.reset();
        document.getElementById('menuImageUpload').value = '';
        renderMenuPreview();
        showMessage(message, id ? 'Menu item updated.' : 'Menu item added.', false);
        await loadMenu();
    } catch (error) {
        showMessage(message, error.message, true);
    }
});

document.getElementById('menuCategoryForm').addEventListener('submit', async event => {
    event.preventDefault();
    const form = event.currentTarget;
    const values = new FormData(form);
    try {
        await request('/api/admin/menu/categories', {
            method: 'POST',
            body: JSON.stringify({ name: String(values.get('name') || '').trim() })
        });
        form.reset();
        await loadMenu();
    } catch (error) {
        showMessage(dashboardMessage, error.message, true);
    }
});

async function loadOrders() {
    const orders = await request('/api/admin/orders');
    const list = document.getElementById('orderList');
    if (!orders.length) return showEmpty(list, 'No restaurant orders have been received yet.');
    list.replaceChildren();
    orders.forEach(order => {
        const card = makeElement('article', 'admin-card');
        card.appendChild(makeElement('h3', '', `${order.orderNumber} · ${order.customerName}`));
        card.appendChild(makeElement('p', '', `${order.serviceType} · Phone: ${order.phone}`));
        if (order.roomNumber) card.appendChild(makeElement('p', '', `Room: ${order.roomNumber}`));
        if (order.tableNumber) card.appendChild(makeElement('p', '', `Table: ${order.tableNumber}`));
        const items = order.items.map(item => `${item.quantity} × ${item.name} (${formatMenuEtb(item.unitPrice)})`).join(' · ');
        card.appendChild(makeElement('p', '', items));
        const instructionText = typeof order.specialInstructions === 'string' && order.specialInstructions.trim()
            ? `Special instructions: ${order.specialInstructions}`
            : 'No special instructions provided.';
        card.appendChild(makeElement('p', 'restaurant-order-instructions', instructionText));
        card.appendChild(makeElement('p', '', `Total ${formatMenuEtb(order.totalPrice)} · ${order.createdAt}`));
        const actions = makeElement('div', 'admin-card-actions');
        const status = createSelect(
            ['pending', 'accepted', 'preparing', 'ready', 'served', 'completed', 'cancelled'],
            order.status
        );
        const save = makeElement('button', 'btn btn-primary', 'Save status');
        save.type = 'button';
        save.addEventListener('click', async () => {
            save.disabled = true;
            try {
                await request(`/api/admin/orders/${encodeURIComponent(order.orderNumber)}`, {
                    method: 'PATCH',
                    body: JSON.stringify({ status: status.value })
                });
                showMessage(dashboardMessage, 'Restaurant order updated.', false);
                await Promise.all([loadOrders(), loadOverview()]);
            } catch (error) {
                showMessage(dashboardMessage, error.message, true);
            } finally {
                save.disabled = false;
            }
        });
        actions.append(status, save);
        card.appendChild(actions);
        list.appendChild(card);
    });
}

function updateAdminNotificationBadges(unreadCount) {
    const count = Number(unreadCount || 0);
    const toolbarBadge = document.getElementById('adminNotifToolbarBadge');
    if (toolbarBadge) toolbarBadge.textContent = String(count);
    const tabBadge = document.getElementById('adminNotifTabBadge');
    if (tabBadge) {
        tabBadge.textContent = String(count);
        tabBadge.hidden = count <= 0;
    }
}

async function loadAdminNotifications() {
    const status = document.getElementById('adminNotifFilterStatus')?.value || '';
    const category = document.getElementById('adminNotifFilterCategory')?.value || '';
    const qs = new URLSearchParams();
    if (status) qs.set('status', status);
    if (category) qs.set('category', category);
    const result = await request(`/api/admin/notifications${qs.toString() ? `?${qs.toString()}` : ''}`);
    updateAdminNotificationBadges(result.unreadCount);
    const list = document.getElementById('adminNotificationList');
    if (!list) return;
    if (!Array.isArray(result.notifications) || !result.notifications.length) {
        return showEmpty(list, 'No notifications match your selection.');
    }
    list.replaceChildren();
    result.notifications.forEach(notif => {
        const card = makeElement('article', `admin-card${notif.isRead ? '' : ' is-unread'}`);
        const heading = makeElement('h3', '', `${notif.title} · ${notif.category.toUpperCase()}`);
        card.appendChild(heading);
        card.appendChild(makeElement('p', '', notif.message));
        const metaParts = [
            notif.createdAt,
            notif.referenceId ? `Ref: ${notif.referenceId}` : '',
            notif.isRead ? `Read${notif.readBy ? ` by ${notif.readBy}` : ''}${notif.readAt ? ` (${notif.readAt})` : ''}` : 'Unread'
        ].filter(Boolean);
        card.appendChild(makeElement('p', '', metaParts.join(' · ')));
        if (!notif.isRead) {
            const actions = makeElement('div', 'admin-card-actions');
            const markBtn = makeElement('button', 'btn btn-outline', 'Mark as read');
            markBtn.type = 'button';
            markBtn.addEventListener('click', async () => {
                markBtn.disabled = true;
                try {
                    const updated = await request(`/api/admin/notifications/${notif.id}/read`, {
                        method: 'PATCH',
                        body: '{}'
                    });
                    updateAdminNotificationBadges(updated.unreadCount);
                    await loadAdminNotifications();
                } catch (error) {
                    showMessage(dashboardMessage, error.message, true);
                    markBtn.disabled = false;
                }
            });
            actions.appendChild(markBtn);
            card.appendChild(actions);
        }
        list.appendChild(card);
    });
}

async function loadReviews() {
    const statusFilter = document.getElementById('reviewFilterStatus')?.value || '';
    const ratingFilter = document.getElementById('reviewFilterRating')?.value || '';
    const searchFilter = document.getElementById('reviewFilterSearch')?.value.trim() || '';
    const qs = new URLSearchParams();
    if (statusFilter) qs.set('status', statusFilter);
    if (ratingFilter) qs.set('rating', ratingFilter);
    if (searchFilter) qs.set('search', searchFilter);

    const [reviews, analytics] = await Promise.all([
        request(`/api/admin/reviews${qs.toString() ? `?${qs.toString()}` : ''}`),
        request('/api/admin/reviews/analytics')
    ]);
    const list = document.getElementById('reviewList');
    const analyticsList = document.getElementById('reviewAnalytics');
    analyticsList.replaceChildren();
    const averageRatings = analytics.averageRatings || {};
    const statusCounts = analytics.statusCounts || {};
    for (const [label, value] of [
        ['Customer reviews', analytics.reviewCount],
        ['Pending moderation', statusCounts.pending || 0],
        ['Published', statusCounts.published || 0],
        ['Average overall rating', averageRatings.overall],
        ['Room cleanliness', averageRatings.cleanliness],
        ['Staff service', averageRatings.staffService],
        ['Food quality', averageRatings.foodQuality],
        ['Positive feedback (4–5)', analytics.positiveCount],
        ['Negative feedback (1–2)', analytics.negativeCount]
    ]) {
        const card = makeElement('article', 'admin-summary-card');
        card.appendChild(makeElement('span', '', label));
        const displayValue = label.startsWith('Average') || [
            'Room cleanliness', 'Staff service', 'Food quality'
        ].includes(label)
            ? `${Number(value || 0).toFixed(1)} / 5`
            : String(Number(value || 0));
        card.appendChild(makeElement('strong', '', displayValue));
        analyticsList.appendChild(card);
    }
    const problemCard = makeElement('article', 'admin-card review-problem-card');
    problemCard.appendChild(makeElement('h3', '', 'Frequently reported problem areas'));
    const problemCategories = analytics.problemCategories || [];
    const reported = problemCategories.filter(problem => Number(problem.count) > 0);
    problemCard.appendChild(makeElement(
        'p',
        '',
        reported.length
            ? reported.map(problem => `${problem.category}: ${problem.count} low rating(s)`).join(' · ')
            : 'No repeated low-rating category has been reported.'
    ));
    analyticsList.appendChild(problemCard);
    if (!reviews.length) return showEmpty(list, 'No guest reviews match the current filter.');
    list.replaceChildren();
    reviews.forEach(review => {
        const card = makeElement('article', 'admin-card');
        card.appendChild(makeElement(
            'h3',
            '',
            `${review.guestName} · ${review.rating}/5${review.verifiedStay ? ' · Verified stay' : ''}`
        ));
        card.appendChild(makeElement('p', '', review.reviewText));
        const categoryRatings = [
            ['Cleanliness', review.cleanlinessRating],
            ['Staff service', review.serviceRating],
            ['Food quality', review.foodRating]
        ].filter(([, rating]) => Number.isInteger(rating));
        if (categoryRatings.length) {
            card.appendChild(makeElement(
                'p',
                '',
                categoryRatings.map(([label, rating]) => `${label}: ${rating}/5`).join(' · ')
            ));
        }
        const moderationInfo = review.moderatedBy
            ? ` · Moderated by ${review.moderatedBy}${review.moderatedAt ? ` (${review.moderatedAt})` : ''}`
            : '';
        card.appendChild(makeElement('p', '', `${review.createdAt} · ${review.status}${moderationInfo}`));
        const response = document.createElement('textarea');
        response.maxLength = 1000;
        response.rows = 3;
        response.value = review.adminResponse || '';
        response.setAttribute('aria-label', `Hotel response to review by ${review.guestName}`);
        response.placeholder = 'Write a response to this guest (optional)';
        card.appendChild(response);
        const actions = makeElement('div', 'admin-card-actions');
        const status = createSelect(['pending', 'published', 'rejected'], review.status);
        status.setAttribute('aria-label', `Moderation status for review by ${review.guestName}`);
        const save = makeElement('button', 'btn btn-primary', 'Save review');
        save.type = 'button';
        save.addEventListener('click', async () => {
            save.disabled = true;
            try {
                await request(`/api/admin/reviews/${review.id}`, {
                    method: 'PATCH',
                    body: JSON.stringify({ status: status.value, adminResponse: response.value })
                });
                showMessage(dashboardMessage, 'Review moderation and response updated.', false);
                await Promise.all([loadReviews(), loadOverview(), loadAdminNotifications()]);
            } catch (error) {
                showMessage(dashboardMessage, error.message, true);
            } finally {
                save.disabled = false;
            }
        });
        actions.append(status, save);
        card.appendChild(actions);
        list.appendChild(card);
    });
}

async function openCustomerDetail(customerId) {
    const detailCard = document.getElementById('customerDetailCard');
    const container = document.getElementById('customerDetailContainer');
    if (!detailCard || !container) return;
    try {
        const detail = await request(`/api/admin/customers/${customerId}`);
        container.replaceChildren();
        const c = detail.customer;
        const summary = detail.summary || {};

        const box = makeElement('div', 'admin-invoice-box');
        box.appendChild(makeElement('h3', '', `${c.fullName} · ${c.active ? 'Active' : 'Inactive'}`));
        box.appendChild(makeElement('p', '', `Email: ${c.email} · Phone: ${c.phone} · Registered: ${c.createdAt}`));
        box.appendChild(makeElement('p', '', `Bookings: ${summary.bookingCount || 0} · Restaurant orders: ${summary.orderCount || 0} · Reviews: ${summary.reviewCount || 0} · Non-cancelled stay value: ${formatEtb(summary.totalBookedValue || 0)}`));

        box.appendChild(makeElement('h4', '', 'Booking history'));
        if (!detail.bookings.length) {
            box.appendChild(makeElement('p', '', 'No reservations recorded for this customer.'));
        } else {
            detail.bookings.forEach(booking => {
                box.appendChild(makeElement(
                    'p',
                    '',
                    `${booking.bookingReference} · ${booking.roomType} · ${booking.checkIn} to ${booking.checkOut} · ${booking.status} · Payment: ${booking.paymentStatus} · ${formatEtb(booking.totalPrice)}`
                ));
            });
        }

        box.appendChild(makeElement('h4', '', 'Restaurant order history'));
        if (!detail.orders.length) {
            box.appendChild(makeElement('p', '', 'No restaurant orders linked to this account.'));
        } else {
            detail.orders.forEach(order => {
                const target = order.roomNumber ? `Room ${order.roomNumber}` : order.tableNumber ? `Table ${order.tableNumber}` : order.serviceType;
                box.appendChild(makeElement(
                    'p',
                    '',
                    `${order.orderNumber} · ${target} · ${order.status} · ${formatEtb(order.totalPrice)}`
                ));
            });
        }

        box.appendChild(makeElement('h4', '', 'Submitted reviews'));
        if (!detail.reviews.length) {
            box.appendChild(makeElement('p', '', 'No guest reviews submitted yet.'));
        } else {
            detail.reviews.forEach(review => {
                box.appendChild(makeElement(
                    'p',
                    '',
                    `${review.rating}/5 (${review.status}) · ${review.createdAt} · ${review.reviewText}`
                ));
            });
        }

        container.appendChild(box);
        detailCard.hidden = false;
    } catch (error) {
        showMessage(dashboardMessage, error.message, true);
    }
}

async function loadCustomers() {
    const list = document.getElementById('customerList');
    if (!list) return;
    const params = new URLSearchParams();
    const searchEl = document.getElementById('customerFilterSearch');
    const statusEl = document.getElementById('customerFilterStatus');
    if (searchEl && searchEl.value.trim()) params.set('search', searchEl.value.trim());
    if (statusEl && statusEl.value) params.set('status', statusEl.value);

    const customers = await request(params.toString() ? `/api/admin/customers?${params.toString()}` : '/api/admin/customers');
    if (!customers.length) {
        showEmpty(list, params.toString() ? 'No customer accounts match the selected filter.' : 'No registered customer accounts yet.');
        return;
    }
    list.replaceChildren();
    customers.forEach(customer => {
        const card = makeElement('article', 'admin-card');
        const heading = makeElement('h3', '', `${customer.fullName} `);
        const badge = makeElement('span', `admin-status-badge ${customer.active ? 'is-active' : 'is-inactive'}`, customer.active ? 'active' : 'inactive');
        heading.appendChild(badge);
        card.appendChild(heading);
        card.appendChild(makeElement('p', '', `Email: ${customer.email} · Phone: ${customer.phone}`));
        card.appendChild(makeElement('p', '', `Bookings: ${customer.bookingCount} · Orders: ${customer.orderCount} · Reviews: ${customer.reviewCount} · Joined: ${customer.createdAt}`));

        const actions = makeElement('div', 'admin-card-actions');
        const viewBtn = makeElement('button', 'btn btn-outline', 'View history');
        viewBtn.type = 'button';
        viewBtn.addEventListener('click', () => openCustomerDetail(customer.id));

        const toggleBtn = makeElement(
            'button',
            customer.active ? 'btn btn-outline' : 'btn btn-primary',
            customer.active ? 'Deactivate' : 'Activate'
        );
        toggleBtn.type = 'button';
        toggleBtn.addEventListener('click', async () => {
            toggleBtn.disabled = true;
            try {
                const nextActive = !customer.active;
                await request(`/api/admin/customers/${customer.id}`, {
                    method: 'PATCH',
                    body: JSON.stringify({ active: nextActive })
                });
                showMessage(
                    dashboardMessage,
                    `${customer.fullName} ${nextActive ? 'activated' : 'deactivated (active sessions cleared)'}.`,
                    false
                );
                await refreshOperationalPanels();
            } catch (error) {
                showMessage(dashboardMessage, error.message, true);
            } finally {
                toggleBtn.disabled = false;
            }
        });

        actions.append(viewBtn, toggleBtn);
        card.appendChild(actions);
        list.appendChild(card);
    });
}

const customerFilterForm = document.getElementById('customerFilterForm');
if (customerFilterForm) {
    customerFilterForm.addEventListener('submit', async event => {
        event.preventDefault();
        try {
            await loadCustomers();
            showMessage(dashboardMessage, '', false);
        } catch (error) {
            showMessage(dashboardMessage, error.message, true);
        }
    });
}

const customerFilterReset = document.getElementById('customerFilterReset');
if (customerFilterReset && customerFilterForm) {
    customerFilterReset.addEventListener('click', async () => {
        customerFilterForm.reset();
        try {
            await loadCustomers();
            showMessage(dashboardMessage, '', false);
        } catch (error) {
            showMessage(dashboardMessage, error.message, true);
        }
    });
}

const closeCustomerDetailBtn = document.getElementById('closeCustomerDetailBtn');
if (closeCustomerDetailBtn) {
    closeCustomerDetailBtn.addEventListener('click', () => {
        const detailCard = document.getElementById('customerDetailCard');
        if (detailCard) detailCard.hidden = true;
    });
}

async function loadStaff() {
    const staff = await request('/api/admin/staff');
    const list = document.getElementById('staffList');
    if (!staff.length) return showEmpty(list, 'No database staff accounts have been created yet.');
    list.replaceChildren();
    staff.forEach(member => {
        const card = makeElement('article', 'admin-card');
        card.appendChild(makeElement('h3', '', `${member.fullName} (@${member.username})`));
        card.appendChild(makeElement('p', '', `Role: ${member.role} · ${member.active ? 'Active' : 'Disabled'} · Created ${member.createdAt}`));
        const controls = makeElement('div', 'admin-inline-form');
        const nameInput = document.createElement('input');
        nameInput.type = 'text';
        nameInput.maxLength = 80;
        nameInput.value = member.fullName;
        const roleSelect = createSelect(staffRoles, member.role);
        const activeSelect = createSelect(['active', 'disabled'], member.active ? 'active' : 'disabled');
        const resetInput = document.createElement('input');
        resetInput.type = 'password';
        resetInput.minLength = 8;
        resetInput.maxLength = 256;
        resetInput.placeholder = 'New password (optional)';
        const saveBtn = makeElement('button', 'btn btn-primary', 'Save staff');
        saveBtn.type = 'button';
        saveBtn.addEventListener('click', async () => {
            saveBtn.disabled = true;
            try {
                await request(`/api/admin/staff/${member.id}`, {
                    method: 'PATCH',
                    body: JSON.stringify({
                        fullName: nameInput.value.trim(),
                        role: roleSelect.value,
                        active: activeSelect.value === 'active',
                        password: resetInput.value || undefined
                    })
                });
                showMessage(dashboardMessage, `Staff account @${member.username} updated.`, false);
                await loadStaff();
            } catch (error) {
                showMessage(dashboardMessage, error.message, true);
            } finally {
                saveBtn.disabled = false;
            }
        });
        controls.append(nameInput, roleSelect, activeSelect, resetInput, saveBtn);
        card.appendChild(controls);
        list.appendChild(card);
    });
}

document.getElementById('staffForm').addEventListener('submit', async event => {
    event.preventDefault();
    const form = event.currentTarget;
    const values = new FormData(form);
    const message = document.getElementById('staffMessage');
    try {
        await request('/api/admin/staff', {
            method: 'POST',
            body: JSON.stringify({
                username: values.get('username').trim(),
                fullName: values.get('fullName').trim(),
                role: values.get('role'),
                password: values.get('password')
            })
        });
        form.reset();
        showMessage(message, 'Staff account created.', false);
        await loadStaff();
    } catch (error) {
        showMessage(message, error.message, true);
    }
});

async function openBookingInvoice(bookingReference) {
    const card = document.getElementById('bookingInvoiceCard');
    const container = document.getElementById('bookingInvoiceContainer');
    try {
        const invoice = await request(`/api/admin/bookings/${encodeURIComponent(bookingReference)}/invoice`);
        container.replaceChildren();
        const box = makeElement('div', 'admin-invoice-box');
        box.appendChild(makeElement('h3', '', `Invoice · ${invoice.bookingReference}`));
        box.appendChild(makeElement('p', '', `Guest: ${invoice.customerName} · Phone: ${invoice.phone} · Email: ${invoice.email}`));
        box.appendChild(makeElement('p', '', `Room: ${invoice.roomType} · ${invoice.floor} · Assigned: ${invoice.assignedRooms.length ? invoice.assignedRooms.join(', ') : 'Unassigned'}`));
        box.appendChild(makeElement('p', '', `Stay: ${invoice.checkIn} to ${invoice.checkOut} (${invoice.nights} night(s) × ${invoice.roomCount} room(s) @ ${formatEtb(invoice.nightlyRate)})`));
        box.appendChild(makeElement('p', '', `Total Charges: ${formatEtb(invoice.totalPrice)} · Paid: ${formatEtb(invoice.totalPaid)} · Refunded: ${formatEtb(invoice.totalRefunded)} · Balance Due: ${formatEtb(invoice.balanceDue)}`));
        if (invoice.payments.length) {
            box.appendChild(makeElement('h4', '', 'Payment History'));
            invoice.payments.forEach(entry => {
                box.appendChild(makeElement('p', '', `${entry.paidAt} · ${entry.receiptNumber} · ${entry.paymentType.toUpperCase()} · ${formatEtb(entry.amount)} · ${entry.method}${entry.referenceCode ? ` (${entry.referenceCode})` : ''}`));
            });
        } else {
            box.appendChild(makeElement('p', '', 'No recorded payment transactions yet.'));
        }
        container.appendChild(box);
        card.hidden = false;
        card.scrollIntoView({ behavior: 'smooth', block: 'center' });
    } catch (error) {
        showMessage(dashboardMessage, error.message, true);
    }
}

document.getElementById('closeInvoiceBtn').addEventListener('click', () => {
    document.getElementById('bookingInvoiceCard').hidden = true;
});

document.getElementById('printInvoiceBtn').addEventListener('click', () => {
    window.print();
});

document.getElementById('walkinForm').addEventListener('submit', async event => {
    event.preventDefault();
    const form = event.currentTarget;
    const values = new FormData(form);
    const message = document.getElementById('walkinMessage');
    const rawRooms = values.get('roomNumbers').trim();
    const roomNumbers = rawRooms
        ? rawRooms.split(',').map(item => item.trim()).filter(Boolean)
        : undefined;
    try {
        const result = await request('/api/admin/bookings', {
            method: 'POST',
            body: JSON.stringify({
                customerName: values.get('customerName').trim(),
                phone: values.get('phone').trim(),
                email: values.get('email').trim(),
                roomType: values.get('roomType'),
                floor: values.get('floor'),
                guests: Number(values.get('guests')),
                roomCount: Number(values.get('roomCount')),
                checkIn: values.get('checkIn'),
                checkOut: values.get('checkOut'),
                paymentMethod: values.get('paymentMethod'),
                status: values.get('status'),
                paymentStatus: values.get('paymentStatus'),
                roomNumbers,
                specialRequests: values.get('specialRequests').trim()
            })
        });
        form.reset();
        initDefaultDates();
        showMessage(message, `Desk booking ${result.bookingReference} created (${result.floor}, ${formatEtb(result.totalPrice)}).`, false);
        await refreshOperationalPanels();
    } catch (error) {
        showMessage(message, error.message, true);
    }
});

async function loadPayments() {
    const requests = [
        request('/api/admin/payments'),
        request('/api/admin/payment-intents'),
        hasRole('manager') ? request('/api/admin/chapa/status') : Promise.resolve(null)
    ];
    const [payments, intents, chapaStatus] = await Promise.all(requests);
    const chapaStatusLine = document.getElementById('chapaGatewayStatus');
    if (chapaStatusLine && chapaStatus) {
        const modeLabel = chapaStatus.mode.toUpperCase();
        const secretState = chapaStatus.secretConfigured ? 'configured' : 'missing';
        const webhookState = chapaStatus.webhookSecretConfigured ? 'configured' : 'missing';
        const callbackScope = chapaStatus.callbackReachablePublicly ? 'public HTTPS ready' : 'local / tunnel needed for webhooks';
        chapaStatusLine.textContent = `Chapa mode: ${modeLabel} · Secret key: ${secretState} · Webhook secret: ${webhookState} · Callback: ${chapaStatus.callbackUrl} (${callbackScope})`;
        chapaStatusLine.classList.toggle('is-error', !chapaStatus.secretConfigured || !chapaStatus.webhookSecretConfigured || chapaStatus.sandboxGuardBlocked);
        chapaStatusLine.classList.toggle('is-success', chapaStatus.secretConfigured && chapaStatus.webhookSecretConfigured && !chapaStatus.sandboxGuardBlocked);
    }
    const list = document.getElementById('paymentList');
    if (!payments.length) {
        showEmpty(list, 'No payment transactions have been recorded yet.');
    } else {
        list.replaceChildren();
        payments.forEach(entry => {
            const card = makeElement('article', 'admin-card');
            const targetLabel = entry.bookingReference
                ? `Booking ${entry.bookingReference} (${entry.bookingGuest || ''})`
                : entry.orderNumber
                    ? `Order ${entry.orderNumber} (${entry.orderGuest || ''})`
                    : `Other income: ${entry.incomeTitle || 'Misc'} (${entry.incomeCategory || 'Other'})`;
            card.appendChild(makeElement('h3', '', `${entry.receiptNumber} · ${formatEtb(entry.amount)} (${entry.paymentType})`));
            card.appendChild(makeElement('p', '', `${targetLabel} · ${entry.method} · Date: ${entry.paidAt}`));
            if (entry.referenceCode || entry.notes) {
                card.appendChild(makeElement('p', '', `${entry.referenceCode ? `Ref: ${entry.referenceCode}` : ''}${entry.referenceCode && entry.notes ? ' · ' : ''}${entry.notes || ''}`));
            }
            card.appendChild(makeElement('p', '', `Recorded by: ${entry.recordedBy || 'staff'}`));
            list.appendChild(card);
        });
    }

    const intentList = document.getElementById('paymentIntentList');
    if (intentList) {
        if (!intents.length) {
            showEmpty(intentList, 'No online Chapa payment attempts recorded yet.');
        } else {
            intentList.replaceChildren();
            intents.forEach(intent => {
                const card = makeElement('article', 'admin-card');
                card.appendChild(makeElement('h3', '', `${intent.txRef} · ${formatEtb(intent.amount)}`));
                card.appendChild(makeElement('p', '', `Booking ${intent.bookingReference} (${intent.customerName}) · Created: ${intent.createdAt}`));
                card.appendChild(makeElement('p', '', `Gateway status: ${intent.gatewayStatus || intent.status}${intent.chapaReference ? ` · Chapa ref: ${intent.chapaReference}` : ''}${intent.verifiedAt ? ` · Verified: ${intent.verifiedAt}` : ''}`));
                const statusLine = makeElement('p', '');
                const badgeClass = intent.status === 'paid'
                    ? 'clean'
                    : intent.status === 'pending'
                        ? 'inspecting'
                        : 'maintenance';
                statusLine.append('Intent status: ', makeElement('span', `admin-status-badge is-${badgeClass}`, intent.status.toUpperCase()));
                card.appendChild(statusLine);
                intentList.appendChild(card);
            });
        }
    }
}

function getOrInitFormIdempotencyKey(form) {
    if (!form.dataset.idemKey) {
        form.dataset.idemKey = (window.crypto && typeof window.crypto.randomUUID === 'function')
            ? window.crypto.randomUUID()
            : `idem-${Date.now()}-${Math.random().toString(16).slice(2, 10)}`;
    }
    return form.dataset.idemKey;
}

const paymentFormEl = document.getElementById('paymentForm');
paymentFormEl.addEventListener('input', () => { delete paymentFormEl.dataset.idemKey; });
paymentFormEl.addEventListener('submit', async event => {
    event.preventDefault();
    const form = event.currentTarget;
    const values = new FormData(form);
    const message = document.getElementById('paymentMessage');
    try {
        const result = await request('/api/admin/payments', {
            method: 'POST',
            body: JSON.stringify({
                targetType: values.get('targetType'),
                reference: values.get('reference').trim(),
                paymentType: values.get('paymentType'),
                method: values.get('method'),
                amount: Number(values.get('amount')),
                paidAt: values.get('paidAt'),
                referenceCode: values.get('referenceCode').trim(),
                notes: values.get('notes').trim(),
                idempotencyKey: getOrInitFormIdempotencyKey(form)
            })
        });
        form.reset();
        delete form.dataset.idemKey;
        initDefaultDates();
        showMessage(message, `Transaction ${result.receiptNumber} recorded.`, false);
        await refreshOperationalPanels();
    } catch (error) {
        showMessage(message, error.message, true);
    }
});

async function loadFinanceReport() {
    const from = document.getElementById('financeFrom').value;
    const to = document.getElementById('financeTo').value;
    const query = new URLSearchParams({ from, to });
    const [report, summary] = await Promise.all([
        request(`/api/admin/reports/finance?${query}`),
        request(`/api/admin/finance/summary?${query}`)
    ]);
    const rev = summary.revenue || {};
    const exp = summary.expenses || {};
    const sup = summary.suppliers || {};
    const pnl = summary.profitAndLoss || {};
    const inv = summary.inventory || {};

    document.getElementById('finRoomCollected').textContent = formatEtb(rev.roomCollected ?? report.roomCollected);
    document.getElementById('finRestaurantCollected').textContent = formatEtb(rev.restaurantCollected ?? report.restaurantCollected);
    const otherEl = document.getElementById('finOtherIncome');
    if (otherEl) otherEl.textContent = formatEtb(rev.otherIncomeCollected || 0);
    const netRevEl = document.getElementById('finNetRevenue');
    if (netRevEl) netRevEl.textContent = formatEtb(rev.netCollectedRevenue ?? report.netCollectedRevenue);
    document.getElementById('finExpenses').textContent = formatEtb(exp.operatingExpensesTotal ?? report.totalExpenses);
    document.getElementById('finNetProfit').textContent = formatEtb(pnl.netOperatingProfit ?? report.netProfit);
    const supPayEl = document.getElementById('finSupplierPayments');
    if (supPayEl) supPayEl.textContent = formatEtb(sup.paymentsInRange || 0);
    const supOpenEl = document.getElementById('finSupplierPayables');
    if (supOpenEl) supOpenEl.textContent = `${formatEtb(sup.outstandingPayables || 0)} (${sup.unpaidInvoiceCount || 0})`;
    const cashEl = document.getElementById('finNetCashFlow');
    if (cashEl) cashEl.textContent = formatEtb(pnl.netCashAfterSupplierPayments ?? report.netProfit);
    document.getElementById('finRefunds').textContent = formatEtb(rev.totalRefunds ?? report.refundsTotal);
    document.getElementById('finOutstanding').textContent = formatEtb(rev.roomPendingBalance ?? report.outstandingBalance);
    const restPendEl = document.getElementById('finRestaurantPending');
    if (restPendEl) restPendEl.textContent = formatEtb(rev.restaurantPendingBalance || 0);
    document.getElementById('finBookedValue').textContent = formatEtb(report.bookedRoomValue);
    document.getElementById('finOccupancy').textContent = `${report.occupancyRatePercent}% (${report.occupiedUnitsToday}/${report.totalBookableUnits})`;
    const invValEl = document.getElementById('finInventoryValuation');
    if (invValEl) invValEl.textContent = formatEtb(inv.totalValuation || 0);
    const lowStockEl = document.getElementById('finLowStockAlerts');
    if (lowStockEl) lowStockEl.textContent = `${inv.lowStockCount || 0} low / ${inv.outOfStockCount || 0} out`;

    const catList = document.getElementById('financeCategoryList');
    if (!report.expensesByCategory.length) {
        showEmpty(catList, 'No expenses recorded in this date range.');
    } else {
        catList.replaceChildren();
        report.expensesByCategory.forEach(item => {
            const card = makeElement('article', 'admin-card');
            card.appendChild(makeElement('h3', '', item.category));
            card.appendChild(makeElement('p', '', formatEtb(item.total)));
            catList.appendChild(card);
        });
    }

    const lowStockList = document.getElementById('financeLowStockList');
    if (lowStockList) {
        const alerts = inv.activeAlerts || [];
        if (!alerts.length) {
            showEmpty(lowStockList, 'No active low-stock or out-of-stock alerts.');
        } else {
            lowStockList.replaceChildren();
            alerts.forEach(alert => {
                const card = makeElement('article', 'admin-card');
                card.appendChild(makeElement('h3', '', `${alert.sku} · ${alert.itemName} (${alert.conditionType.replace('_', ' ').toUpperCase()})`));
                card.appendChild(makeElement(
                    'p',
                    '',
                    `On hand: ${alert.quantity} · Min: ${alert.minimumStock} · Unit cost: ${formatEtb(alert.unitCost)}${alert.preferredSupplierName ? ` · Preferred supplier: ${alert.preferredSupplierName}` : ''}`
                ));
                card.appendChild(makeElement(
                    'p',
                    '',
                    alert.acknowledgedBy ? `Acknowledged by ${alert.acknowledgedBy}` : 'Unacknowledged reorder alert'
                ));
                lowStockList.appendChild(card);
            });
        }
    }
}

async function loadOtherIncome() {
    const list = document.getElementById('otherIncomeList');
    if (!list) return;
    const from = document.getElementById('financeFrom').value;
    const to = document.getElementById('financeTo').value;
    const rows = await request(`/api/admin/finance/other-income?${new URLSearchParams({ from, to })}`);
    if (!rows.length) {
        showEmpty(list, 'No other-income entries recorded in this date range.');
        return;
    }
    list.replaceChildren();
    rows.forEach(entry => {
        const card = makeElement('article', 'admin-card');
        card.appendChild(makeElement('h3', '', `${entry.incomeTitle} · ${formatEtb(entry.amount)}`));
        card.appendChild(makeElement('p', '', `${entry.incomeCategory} · ${entry.method} · ${entry.paidAt} · Ref: ${entry.receiptNumber}`));
        if (entry.referenceCode || entry.notes) {
            card.appendChild(makeElement('p', '', `${entry.referenceCode ? `External ref: ${entry.referenceCode}` : ''}${entry.referenceCode && entry.notes ? ' · ' : ''}${entry.notes || ''}`));
        }
        card.appendChild(makeElement('p', '', `Recorded by ${entry.recordedBy}`));
        list.appendChild(card);
    });
}

async function loadFinanceLedger() {
    const list = document.getElementById('financeLedgerList');
    const summaryLine = document.getElementById('financeLedgerSummaryLine');
    if (!list) return;
    const from = document.getElementById('financeFrom').value;
    const to = document.getElementById('financeTo').value;
    const params = new URLSearchParams({ from, to });
    const entryType = document.getElementById('ledgerEntryTypeFilter')?.value || '';
    const search = document.getElementById('ledgerSearchInput')?.value.trim() || '';
    if (entryType) params.set('entryType', entryType);
    if (search) params.set('search', search);

    const data = await request(`/api/admin/finance/ledger?${params.toString()}`);
    const t = data.totals || {};
    if (summaryLine) {
        summaryLine.textContent = `Inflows: ${formatEtb(t.inflows || 0)} · Refunds: ${formatEtb(t.refunds || 0)} · Operating expenses: ${formatEtb(t.operatingExpenses || 0)} · Supplier payments (AP): ${formatEtb(t.supplierPayments || 0)} · Net operating profit: ${formatEtb(t.netProfit || 0)}`;
    }
    const entries = data.entries || [];
    if (!entries.length) {
        showEmpty(list, 'No ledger transactions match the selected date range and filter.');
        return;
    }
    list.replaceChildren();
    entries.forEach(entry => {
        const card = makeElement('article', 'admin-card');
        const sign = entry.direction === 'inflow' ? '+' : '-';
        card.appendChild(makeElement('h3', '', `${entry.entryDate} · ${entry.title} · ${sign}${formatEtb(entry.amount)}`));
        card.appendChild(makeElement(
            'p',
            '',
            `${entry.entryType.replace('_', ' ')} · ${entry.category} · ${entry.method} · Ref: ${entry.referenceNumber} · By ${entry.recordedBy || 'staff'}${entry.entryType === 'supplier_payment' ? ' · AP settlement (not counted in operating expenses)' : ''}`
        ));
        if (entry.notes) card.appendChild(makeElement('p', '', entry.notes));
        list.appendChild(card);
    });
}

async function loadExpenses() {
    const expenses = await request('/api/admin/expenses');
    const list = document.getElementById('expenseList');
    if (!expenses.length) return showEmpty(list, 'No hotel expenses have been recorded yet.');
    list.replaceChildren();
    const canDeleteExpense = hasRole('manager');
    expenses.forEach(expense => {
        const card = makeElement('article', 'admin-card');
        card.appendChild(makeElement('h3', '', `${expense.title} · ${formatEtb(expense.amount)}`));
        card.appendChild(makeElement('p', '', `${expense.category} · ${expense.expenseDate} · By ${expense.recordedBy || 'manager'}`));
        if (expense.notes) card.appendChild(makeElement('p', '', expense.notes));
        if (canDeleteExpense) {
            const actions = makeElement('div', 'admin-card-actions');
            const delBtn = makeElement('button', 'btn btn-outline', 'Delete');
            delBtn.type = 'button';
            delBtn.addEventListener('click', async () => {
                delBtn.disabled = true;
                try {
                    await request(`/api/admin/expenses/${expense.id}`, { method: 'DELETE' });
                    showMessage(dashboardMessage, 'Expense deleted.', false);
                    await refreshOperationalPanels();
                } catch (error) {
                    showMessage(dashboardMessage, error.message, true);
                    delBtn.disabled = false;
                }
            });
            actions.appendChild(delBtn);
            card.appendChild(actions);
        }
        list.appendChild(card);
    });
}

async function loadAuditLogs() {
    const endpoint = hasRole('manager') ? '/api/admin/audit-logs' : '/api/admin/finance/audit-logs';
    const logs = await request(endpoint);
    const list = document.getElementById('auditLogList');
    if (!logs.length) return showEmpty(list, 'No staff audit events recorded yet.');
    list.replaceChildren();
    logs.forEach(entry => {
        const card = makeElement('article', 'admin-card');
        card.appendChild(makeElement('h3', '', `${entry.action} · ${entry.targetType} ${entry.targetId}`));
        card.appendChild(makeElement('p', '', `${entry.actorUsername} (${entry.actorRole}) · ${entry.createdAt}`));
        if (entry.details) card.appendChild(makeElement('p', '', entry.details));
        list.appendChild(card);
    });
}

document.getElementById('financeFilterForm').addEventListener('submit', async event => {
    event.preventDefault();
    try {
        await Promise.all([loadFinanceReport(), loadOtherIncome(), loadFinanceLedger()]);
    } catch (error) {
        showMessage(dashboardMessage, error.message, true);
    }
});

const otherIncomeFormEl = document.getElementById('otherIncomeForm');
if (otherIncomeFormEl) {
    otherIncomeFormEl.addEventListener('input', () => { delete otherIncomeFormEl.dataset.idemKey; });
    otherIncomeFormEl.addEventListener('submit', async event => {
        event.preventDefault();
        const form = event.currentTarget;
        const values = new FormData(form);
        const message = document.getElementById('otherIncomeMessage');
        try {
            const res = await request('/api/admin/finance/other-income', {
                method: 'POST',
                body: JSON.stringify({
                    incomeCategory: values.get('incomeCategory'),
                    incomeTitle: String(values.get('incomeTitle') || '').trim(),
                    method: values.get('method'),
                    amount: Number(values.get('amount')),
                    paidAt: values.get('paidAt'),
                    referenceCode: String(values.get('referenceCode') || '').trim(),
                    notes: String(values.get('notes') || '').trim(),
                    idempotencyKey: getOrInitFormIdempotencyKey(form)
                })
            });
            form.reset();
            delete form.dataset.idemKey;
            initDefaultDates();
            showMessage(message, `Other income ${res.receiptNumber} recorded.`, false);
            await refreshOperationalPanels();
        } catch (error) {
            showMessage(message, error.message, true);
        }
    });
}

const financeLedgerFilterFormEl = document.getElementById('financeLedgerFilterForm');
if (financeLedgerFilterFormEl) {
    financeLedgerFilterFormEl.addEventListener('submit', async event => {
        event.preventDefault();
        try {
            await loadFinanceLedger();
        } catch (error) {
            showMessage(dashboardMessage, error.message, true);
        }
    });
}

const expenseFormEl = document.getElementById('expenseForm');
expenseFormEl.addEventListener('input', () => { delete expenseFormEl.dataset.idemKey; });
expenseFormEl.addEventListener('submit', async event => {
    event.preventDefault();
    const form = event.currentTarget;
    const values = new FormData(form);
    const message = document.getElementById('expenseMessage');
    try {
        await request('/api/admin/expenses', {
            method: 'POST',
            body: JSON.stringify({
                category: values.get('category'),
                title: values.get('title').trim(),
                amount: Number(values.get('amount')),
                expenseDate: values.get('expenseDate'),
                notes: values.get('notes').trim(),
                idempotencyKey: getOrInitFormIdempotencyKey(form)
            })
        });
        form.reset();
        delete form.dataset.idemKey;
        initDefaultDates();
        showMessage(message, 'Expense saved.', false);
        await refreshOperationalPanels();
    } catch (error) {
        showMessage(message, error.message, true);
    }
});

function populateMaintenanceFormOptions() {
    const roomSelects = [document.getElementById('mntRoomId'), document.getElementById('eqRoomId')];
    roomSelects.forEach((select, idx) => {
        if (!select) return;
        const previous = select.value;
        select.replaceChildren();
        const blank = document.createElement('option');
        blank.value = '';
        blank.textContent = idx === 0 ? 'Common area / Non-room' : 'Common / Utility asset';
        select.appendChild(blank);
        loadedMaintenanceRooms.forEach(room => {
            const opt = document.createElement('option');
            opt.value = String(room.id);
            opt.textContent = `Room ${room.roomNumber} (${room.roomType} · ${room.floor} · ${room.housekeepingStatus})`;
            select.appendChild(opt);
        });
        if (loadedMaintenanceRooms.some(r => String(r.id) === previous)) select.value = previous;
    });

    const eqSelect = document.getElementById('mntEquipmentId');
    if (eqSelect) {
        const prevEq = eqSelect.value;
        eqSelect.replaceChildren();
        const blank = document.createElement('option');
        blank.value = '';
        blank.textContent = 'No linked equipment';
        eqSelect.appendChild(blank);
        loadedMaintenanceEquipment.forEach(asset => {
            const opt = document.createElement('option');
            opt.value = String(asset.id);
            opt.textContent = `${asset.assetCode} · ${asset.name}${asset.roomNumber ? ` (Room ${asset.roomNumber})` : ''}`;
            eqSelect.appendChild(opt);
        });
        if (loadedMaintenanceEquipment.some(a => String(a.id) === prevEq)) eqSelect.value = prevEq;
    }

    const techSelect = document.getElementById('mntTechId');
    if (techSelect) {
        const prevTech = techSelect.value;
        techSelect.replaceChildren();
        const blank = document.createElement('option');
        blank.value = '';
        blank.textContent = 'Unassigned';
        techSelect.appendChild(blank);
        loadedMaintenanceTechnicians.forEach(member => {
            const opt = document.createElement('option');
            opt.value = String(member.id);
            opt.textContent = `${member.fullName} (${member.role})`;
            techSelect.appendChild(opt);
        });
        if (loadedMaintenanceTechnicians.some(t => String(t.id) === prevTech)) techSelect.value = prevTech;
    }

    const offlineLabel = document.getElementById('mntOfflineLabel');
    const offlineCheck = document.getElementById('mntTakeOffline');
    if (offlineLabel && offlineCheck) {
        const allowOffline = hasRole('manager', 'maintenance', 'housekeeping');
        offlineLabel.hidden = !allowOffline;
        if (!allowOffline) offlineCheck.checked = false;
    }
}

function renderMaintenanceTickets() {
    const list = document.getElementById('mntTicketList');
    if (!list) return;
    const statusFilter = document.getElementById('mntFilterStatus').value;
    const priorityFilter = document.getElementById('mntFilterPriority').value;
    const filtered = loadedMaintenanceTickets.filter(ticket =>
        (!statusFilter || ticket.status === statusFilter) &&
        (!priorityFilter || ticket.priority === priorityFilter)
    );
    if (!filtered.length) {
        showEmpty(list, loadedMaintenanceTickets.length ? 'No maintenance tickets match the selected filters.' : 'No maintenance work orders submitted yet.');
        return;
    }
    list.replaceChildren();
    const canManageTickets = hasRole('manager', 'maintenance', 'housekeeping');
    const canPostExpense = hasRole('manager');

    filtered.forEach(ticket => {
        const card = makeElement('article', 'admin-card');
        card.appendChild(makeElement('h3', '', `${ticket.ticketNumber} · ${ticket.title} (${ticket.priority.toUpperCase()})`));
        card.appendChild(makeElement('p', '', `${ticket.maintenanceType} · ${ticket.issueCategory} · ${ticket.locationLabel || (ticket.roomNumber ? `Room ${ticket.roomNumber}` : 'General')}${ticket.equipmentCode ? ` · Asset ${ticket.equipmentCode}` : ''}`));
        if (ticket.description) card.appendChild(makeElement('p', '', ticket.description));

        const badgeClass = ['resolved', 'closed'].includes(ticket.status)
            ? 'clean'
            : ticket.status === 'awaiting_parts'
                ? 'inspecting'
                : ticket.status === 'cancelled'
                    ? 'dirty'
                    : 'maintenance';
        const statusRow = makeElement('p', '');
        statusRow.append('Status: ', makeElement('span', `admin-status-badge is-${badgeClass}`, ticket.status.replace('_', ' ').toUpperCase()));
        if (ticket.takesRoomOffline) statusRow.append(' · ROOM OFFLINE');
        if (ticket.assignedName) statusRow.append(` · Tech: ${ticket.assignedName}`);
        if (ticket.estimatedCost !== null) {
            statusRow.append(` · Est: ${formatEtb(ticket.estimatedCost)} · Actual: ${formatEtb(ticket.actualCost)}`);
        }
        card.appendChild(statusRow);

        const isClosed = ticket.status === 'closed' || ticket.status === 'cancelled';
        if (canManageTickets && !isClosed) {
            const controls = makeElement('div', 'admin-inline-form');
            const techSelect = document.createElement('select');
            const blankOpt = document.createElement('option');
            blankOpt.value = '';
            blankOpt.textContent = 'Unassigned';
            techSelect.appendChild(blankOpt);
            loadedMaintenanceTechnicians.forEach(member => {
                const opt = document.createElement('option');
                opt.value = String(member.id);
                opt.textContent = member.fullName;
                if (ticket.assignedStaffId && Number(ticket.assignedStaffId) === member.id) opt.selected = true;
                techSelect.appendChild(opt);
            });

            const notesInput = document.createElement('input');
            notesInput.type = 'text';
            notesInput.maxLength = 500;
            notesInput.placeholder = 'Resolution or repair notes';
            notesInput.value = ticket.resolutionNotes || '';

            const sendTicketPatch = async nextStatus => {
                try {
                    const body = {
                        status: nextStatus,
                        assignedStaffId: techSelect.value ? Number(techSelect.value) : null,
                        resolutionNotes: notesInput.value.trim()
                    };
                    if (!body.assignedStaffId && ticket.assignedName && !techSelect.value) {
                        body.assignedName = ticket.assignedName;
                    }
                    const res = await request(`/api/admin/maintenance/tickets/${ticket.id}`, {
                        method: 'PATCH',
                        body: JSON.stringify(body)
                    });
                    const extra = res.roomRestoredToDirty ? ' Room returned to housekeeping (dirty) for cleaning.' : '';
                    showMessage(dashboardMessage, `Ticket ${ticket.ticketNumber} updated (${nextStatus.replace('_', ' ')}).${extra}`, false);
                    await refreshOperationalPanels();
                } catch (error) {
                    showMessage(dashboardMessage, error.message, true);
                }
            };

            controls.append(techSelect, notesInput);
            if (ticket.status === 'open' || ticket.status === 'assigned') {
                const startBtn = makeElement('button', 'btn btn-outline', 'Start work');
                startBtn.type = 'button';
                startBtn.addEventListener('click', () => sendTicketPatch('in_progress'));
                controls.appendChild(startBtn);
            }
            if (['open', 'assigned', 'in_progress'].includes(ticket.status)) {
                const partsBtn = makeElement('button', 'btn btn-outline', 'Awaiting parts');
                partsBtn.type = 'button';
                partsBtn.addEventListener('click', () => sendTicketPatch('awaiting_parts'));
                controls.appendChild(partsBtn);
            }
            if (!['resolved', 'closed', 'cancelled'].includes(ticket.status)) {
                const resolveBtn = makeElement('button', 'btn btn-primary', ticket.takesRoomOffline ? 'Resolve -> Housekeeping' : 'Resolve');
                resolveBtn.type = 'button';
                resolveBtn.addEventListener('click', () => sendTicketPatch('resolved'));
                controls.appendChild(resolveBtn);
            }
            if (ticket.status === 'resolved') {
                const closeBtn = makeElement('button', 'btn btn-primary', 'Close ticket');
                closeBtn.type = 'button';
                closeBtn.addEventListener('click', () => sendTicketPatch('closed'));
                controls.appendChild(closeBtn);
            } else {
                const cancelBtn = makeElement('button', 'btn btn-outline', 'Cancel');
                cancelBtn.type = 'button';
                cancelBtn.addEventListener('click', () => sendTicketPatch('cancelled'));
                controls.appendChild(cancelBtn);
            }
            card.appendChild(controls);
        } else if (ticket.resolutionNotes) {
            card.appendChild(makeElement('p', '', `Resolution: ${ticket.resolutionNotes}`));
        }

        if (canPostExpense && ticket.status !== 'cancelled' && !ticket.expenseId) {
            const expRow = makeElement('div', 'admin-inline-form');
            const costInput = document.createElement('input');
            costInput.type = 'number';
            costInput.min = '1';
            costInput.step = '1';
            costInput.placeholder = 'Final cost (ETB)';
            if (ticket.actualCost > 0) costInput.value = String(ticket.actualCost);
            else if (ticket.estimatedCost > 0) costInput.value = String(ticket.estimatedCost);
            const postExpBtn = makeElement('button', 'btn btn-outline', 'Post to Maintenance Expenses');
            postExpBtn.type = 'button';
            postExpBtn.addEventListener('click', async () => {
                postExpBtn.disabled = true;
                try {
                    await request(`/api/admin/maintenance/tickets/${ticket.id}/expense`, {
                        method: 'POST',
                        body: JSON.stringify({
                            amount: Number(costInput.value),
                            expenseDate: hotelToday(),
                            notes: ticket.resolutionNotes || ''
                        })
                    });
                    showMessage(dashboardMessage, `Maintenance expense recorded for ${ticket.ticketNumber}.`, false);
                    await refreshOperationalPanels();
                } catch (error) {
                    showMessage(dashboardMessage, error.message, true);
                    postExpBtn.disabled = false;
                }
            });
            expRow.append(costInput, postExpBtn);
            card.appendChild(expRow);
        } else if (ticket.expenseId) {
            card.appendChild(makeElement('p', '', `Linked Expense #${ticket.expenseId} (${formatEtb(ticket.actualCost)})`));
        }

        list.appendChild(card);
    });
}

function renderMaintenanceEquipment() {
    const list = document.getElementById('mntEquipmentList');
    if (!list) return;
    if (!loadedMaintenanceEquipment.length) {
        showEmpty(list, 'No hotel or room equipment assets registered yet.');
        return;
    }
    list.replaceChildren();
    loadedMaintenanceEquipment.forEach(asset => {
        const card = makeElement('article', 'admin-card');
        card.appendChild(makeElement('h3', '', `${asset.assetCode} · ${asset.name} (${asset.category})`));
        card.appendChild(makeElement('p', '', `${asset.roomNumber ? `Room ${asset.roomNumber} · ` : ''}${asset.locationLabel || 'Hotel asset'} · Status: ${asset.status.toUpperCase()}`));
        const serviceInfo = `Last service: ${asset.lastServiceDate || 'N/A'} · Next service: ${asset.nextServiceDate || 'N/A'}${asset.overdue ? ' (OVERDUE)' : asset.dueSoon ? ' (DUE SOON)' : ''}`;
        card.appendChild(makeElement('p', '', serviceInfo));
        list.appendChild(card);
    });
}

function renderMaintenanceLogs() {
    const list = document.getElementById('mntLogList');
    if (!list) return;
    if (!loadedMaintenanceLogs.length) {
        showEmpty(list, 'No maintenance history logs recorded yet.');
        return;
    }
    list.replaceChildren();
    loadedMaintenanceLogs.slice(0, 30).forEach(entry => {
        const card = makeElement('article', 'admin-card');
        const label = entry.previousStatus ? `${entry.previousStatus} -> ${entry.nextStatus}` : `-> ${entry.nextStatus}`;
        card.appendChild(makeElement('h3', '', `${entry.ticketNumber} · ${entry.actionType} (${label})`));
        card.appendChild(makeElement('p', '', `${entry.createdAt} · By ${entry.changedBy || 'staff'}${entry.roomNumber ? ` · Room ${entry.roomNumber}` : ''}${entry.assetCode ? ` · Asset ${entry.assetCode}` : ''}`));
        if (entry.notes) card.appendChild(makeElement('p', '', entry.notes));
        list.appendChild(card);
    });
}

async function loadMaintenanceReport() {
    const card = document.getElementById('mntReportCard');
    if (!card) return;
    const canSeeReport = hasRole('manager', 'maintenance');
    card.hidden = !canSeeReport;
    if (!canSeeReport) return;

    const from = document.getElementById('mntReportFrom').value;
    const to = document.getElementById('mntReportTo').value;
    const report = await request(`/api/admin/maintenance/reports?${new URLSearchParams({ from, to })}`);
    document.getElementById('mntSumOpenUrgent').textContent = `${report.openTickets} / ${report.urgentTickets}`;
    document.getElementById('mntSumOffline').textContent = String(report.roomsOffline);
    document.getElementById('mntSumTypes').textContent = `${report.preventiveInRange} / ${report.correctiveInRange}`;
    document.getElementById('mntSumOverdueEq').textContent = String(report.overdueEquipment);
    document.getElementById('mntSumAvgHours').textContent = `${report.avgResolutionHours}h`;
    const expCard = document.getElementById('mntExpenseCard');
    if (expCard) {
        expCard.hidden = report.totalMaintenanceExpenses === null;
        if (report.totalMaintenanceExpenses !== null) {
            document.getElementById('mntSumExpense').textContent = formatEtb(report.totalMaintenanceExpenses);
        }
    }
}

async function loadMaintenance() {
    const canSeeEquipment = hasRole('manager', 'maintenance', 'housekeeping');
    const eqForm = document.getElementById('mntEquipmentForm');
    const eqCard = document.getElementById('mntEquipmentCard');
    const genBtn = document.getElementById('generatePreventiveBtn');
    if (eqForm) eqForm.hidden = !hasRole('manager', 'maintenance');
    if (eqCard) eqCard.hidden = !canSeeEquipment;
    if (genBtn) genBtn.hidden = !hasRole('manager', 'maintenance');

    const [rooms, techs, tickets, logs, equipment] = await Promise.all([
        request('/api/admin/maintenance/rooms'),
        request('/api/admin/maintenance/technicians'),
        request('/api/admin/maintenance/tickets'),
        request('/api/admin/maintenance/logs'),
        canSeeEquipment ? request('/api/admin/maintenance/equipment') : Promise.resolve([])
    ]);
    loadedMaintenanceRooms = rooms;
    loadedMaintenanceTechnicians = techs;
    loadedMaintenanceTickets = tickets;
    loadedMaintenanceLogs = logs;
    loadedMaintenanceEquipment = equipment;

    populateMaintenanceFormOptions();
    renderMaintenanceTickets();
    renderMaintenanceEquipment();
    renderMaintenanceLogs();
    await loadMaintenanceReport();
}

let loadedInventoryCategories = [];
let loadedInventoryItems = [];
let activeInventoryItems = [];
let loadedInventorySuppliers = [];
let loadedPurchaseOrders = [];
let loadedSupplierInvoices = [];
let lastInventoryReport = { type: 'stock', from: '', to: '' };
let inventoryItemPage = 1;
let latestInventoryMonthlyActivity = [];

function replaceSelectOptions(select, options, placeholder, selectedValue) {
    if (!select) return;
    const previous = selectedValue === undefined ? select.value : String(selectedValue);
    select.replaceChildren();
    if (placeholder) {
        const option = document.createElement('option');
        option.value = '';
        option.textContent = placeholder;
        select.appendChild(option);
    }
    options.forEach(item => {
        const option = document.createElement('option');
        option.value = String(item.value);
        option.textContent = item.label;
        select.appendChild(option);
    });
    if (Array.from(select.options).some(option => option.value === previous)) {
        select.value = previous;
    }
}

function inventoryUuid() {
    if (crypto.randomUUID) return crypto.randomUUID();
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, value => value.toString(16).padStart(2, '0')).join('');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function bindFormIdempotency(form) {
    ['input', 'change'].forEach(eventName => {
        form.addEventListener(eventName, event => {
            if (event.target.name !== 'idempotencyKey') form.elements.idempotencyKey.value = '';
        });
    });
}

[
    'inventoryStockInForm', 'inventoryStockOutForm', 'purchaseOrderForm',
    'goodsReceivingForm', 'supplierPaymentForm'
].forEach(id => bindFormIdempotency(document.getElementById(id)));

function inventoryQuery(form) {
    return new URLSearchParams(new FormData(form));
}

function populateInventorySelects() {
    const categories = loadedInventoryCategories.map(category => ({
        value: category.id, label: `${category.name}${category.active ? '' : ' (inactive)'}`
    }));
    replaceSelectOptions(document.getElementById('inventoryItemCategory'),
        loadedInventoryCategories.filter(category => category.active).map(category => ({
            value: category.id, label: category.name
        })), 'Choose category');
    replaceSelectOptions(document.getElementById('inventoryCategoryFilter'), categories, 'All categories');
    replaceSelectOptions(document.getElementById('inventoryHistoryCategory'), categories, 'All categories');
    const items = activeInventoryItems.map(item => ({
        value: item.id, label: `${item.name} (${item.sku}) · ${item.quantity} ${item.unitOfMeasure}`
    }));
    [
        ['inventoryStockInItem', 'Choose item'],
        ['inventoryStockOutItem', 'Choose item'],
        ['inventoryHistoryItem', 'All items']
    ].forEach(([id, placeholder]) => {
        replaceSelectOptions(document.getElementById(id), items, placeholder);
    });
    const suppliers = loadedInventorySuppliers
        .filter(supplier => supplier.active)
        .map(supplier => ({ value: supplier.id, label: supplier.companyName }));
    replaceSelectOptions(document.getElementById('inventoryPreferredSupplier'), suppliers, 'None selected');
}

function renderInventoryItems(items) {
    const body = document.getElementById('inventoryItemRows');
    body.replaceChildren();
    if (!items.length) {
        const row = document.createElement('tr');
        const cell = makeElement('td', '', 'No inventory items match these filters.');
        cell.colSpan = 8;
        row.appendChild(cell);
        body.appendChild(row);
        return;
    }
    items.forEach(item => {
        const row = document.createElement('tr');
        [
            `${item.sku} · ${item.name}`,
            item.categoryName,
            `${item.quantity} ${item.unitOfMeasure}`,
            `${item.minimumStock} / ${item.maximumStock === null ? '—' : item.maximumStock}`,
            formatEtb(item.unitCost),
            item.storageLocation || '—',
            item.active ? 'Active' : 'Inactive'
        ].forEach(value => row.appendChild(makeElement('td', '', value)));
        const actions = makeElement('td');
        if (hasRole('manager', 'inventory_manager')) {
            const edit = makeElement('button', 'btn btn-outline', 'Edit');
            edit.type = 'button';
            edit.addEventListener('click', () => editInventoryItem(item));
            actions.appendChild(edit);
        }
        row.appendChild(actions);
        body.appendChild(row);
    });
}

function editInventoryItem(item) {
    const form = document.getElementById('inventoryItemForm');
    form.elements.itemId.value = item.id;
    form.elements.name.value = item.name;
    form.elements.sku.value = item.sku;
    form.elements.categoryId.value = String(item.categoryId);
    form.elements.unitOfMeasure.value = item.unitOfMeasure;
    form.elements.minimumStock.value = item.minimumStock;
    form.elements.maximumStock.value = item.maximumStock === null ? '' : item.maximumStock;
    form.elements.unitCost.value = item.unitCost;
    form.elements.preferredSupplierId.value = item.preferredSupplierId || '';
    form.elements.storageLocation.value = item.storageLocation;
    form.elements.description.value = item.description;
    form.elements.active.value = String(item.active);
    document.getElementById('inventoryItemFormTitle').textContent = `Edit inventory item · ${item.sku}`;
    document.getElementById('inventoryItemActiveWrap').hidden = false;
    form.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function renderInventoryCategories() {
    const list = document.getElementById('inventoryCategoryList');
    if (!loadedInventoryCategories.length) return showEmpty(list, 'No inventory categories have been created.');
    list.replaceChildren();
    loadedInventoryCategories.forEach(category => {
        const card = makeElement('article', 'admin-card');
        card.appendChild(makeElement('h3', '', category.name));
        card.appendChild(makeElement('p', '', `${category.description || 'No description'} · ${category.itemCount} active item(s) · ${category.active ? 'Active' : 'Inactive'}`));
        const actions = makeElement('div', 'admin-card-actions');
        const edit = makeElement('button', 'btn btn-outline', 'Edit');
        edit.type = 'button';
        edit.addEventListener('click', () => {
            const form = document.getElementById('inventoryCategoryForm');
            form.elements.categoryId.value = category.id;
            form.elements.name.value = category.name;
            form.elements.description.value = category.description;
            showMessage(document.getElementById('inventoryCategoryMessage'), `Editing ${category.name}.`, false);
        });
        const remove = makeElement('button', 'btn btn-outline', 'Delete');
        remove.type = 'button';
        remove.addEventListener('click', async () => {
            if (!(await openAdminConfirmDialog(`Delete category "${category.name}"?`, 'Delete Inventory Category', 'Delete'))) return;
            try {
                await request(`/api/admin/inventory/categories/${category.id}`, { method: 'DELETE' });
                showMessage(document.getElementById('inventoryCategoryMessage'), 'Category deleted or archived.', false);
                await loadInventoryPanel();
            } catch (error) {
                showMessage(document.getElementById('inventoryCategoryMessage'), error.message, true);
            }
        });
        actions.append(edit, remove);
        card.appendChild(actions);
        list.appendChild(card);
    });
}

function renderInventoryDashboard(data) {
    const summary = data.summary;
    latestInventoryMonthlyActivity = data.monthlyActivity;
    document.getElementById('inventoryTotalItems').textContent = String(summary.totalItems);
    document.getElementById('inventoryTotalCategories').textContent = String(summary.totalCategories);
    document.getElementById('inventoryTotalQuantity').textContent = Number(summary.totalQuantity).toLocaleString();
    document.getElementById('inventoryValuation').textContent = formatEtb(summary.valuation);
    document.getElementById('inventoryLowStock').textContent = String(summary.lowStockItems);
    document.getElementById('inventoryOutOfStock').textContent = String(summary.outOfStockItems);
    document.getElementById('inventoryOverstock').textContent = String(summary.overstockItems);
    document.getElementById('inventoryMovementCount').textContent = String(data.activity.transactionCount);

    renderInventoryActivityChart();
    renderRecentInventoryActivity(data.transactions);
    renderRecentInventoryPurchases(data.purchases);
    renderInventoryAlerts(data.alerts);
}

function renderInventoryActivityChart() {
    const chart = document.getElementById('inventoryActivityChart');
    const mode = document.getElementById('inventoryChartMetric').value;
    chart.replaceChildren();
    if (!latestInventoryMonthlyActivity.length) {
        chart.appendChild(makeElement('p', 'admin-empty', 'No stock movements have been recorded yet.'));
        return;
    }
    const values = latestInventoryMonthlyActivity.flatMap(month => [
        ...(mode === 'out' ? [] : [Number(month.stockIn)]),
        ...(mode === 'in' ? [] : [Number(month.stockOut)])
    ]);
    const maxValue = Math.max(1, ...values);
    latestInventoryMonthlyActivity.forEach(month => {
        const group = makeElement('div', 'inventory-chart-month');
        const bars = makeElement('div', 'inventory-chart-bars');
        const series = [
            ...(mode === 'out' ? [] : [['in', month.stockIn]]),
            ...(mode === 'in' ? [] : [['out', month.stockOut]])
        ];
        series.forEach(([kind, value]) => {
            const bar = makeElement('span', `inventory-chart-bar inventory-chart-${kind}`);
            bar.style.height = `${Math.max(3, (Number(value) / maxValue) * 100)}%`;
            bar.title = `${kind === 'in' ? 'Stock in' : 'Stock out'}: ${value}`;
            bars.appendChild(bar);
        });
        group.append(bars, makeElement('span', 'inventory-chart-label', month.month));
        chart.appendChild(group);
    });
}

function renderRecentInventoryActivity(transactions) {
    const list = document.getElementById('inventoryRecentTransactions');
    if (!transactions.length) return showEmpty(list, 'No stock transactions have been recorded.');
    list.replaceChildren();
    transactions.forEach(transaction => {
        const card = makeElement('article', 'admin-card');
        card.appendChild(makeElement('h3', '', `${transaction.transactionType} · ${transaction.itemName} (${transaction.sku})`));
        card.appendChild(makeElement('p', '', `${transaction.createdAt} · Change ${transaction.quantityChange} · On hand ${transaction.quantityAfter} · ${transaction.actorUsername}${transaction.referenceNumber ? ` · Ref ${transaction.referenceNumber}` : ''}`));
        list.appendChild(card);
    });
}

function renderRecentInventoryPurchases(purchases) {
    const list = document.getElementById('inventoryRecentPurchases');
    if (!purchases.length) return showEmpty(list, 'No purchase orders have been recorded.');
    list.replaceChildren();
    purchases.forEach(purchase => {
        const card = makeElement('article', 'admin-card');
        card.appendChild(makeElement('h3', '', `${purchase.poNumber} · ${purchase.supplierName}`));
        card.appendChild(makeElement('p', '', `${purchase.status.replace(/_/g, ' ')} · ${formatEtb(purchase.grandTotal)} · ${purchase.orderedAt}`));
        list.appendChild(card);
    });
}

function renderInventoryAlerts(alerts) {
    const list = document.getElementById('inventoryAlertList');
    if (!alerts.length) return showEmpty(list, 'No active stock alerts.');
    list.replaceChildren();
    alerts.forEach(alert => {
        const card = makeElement('article', 'admin-card');
        const message = `${alert.conditionType.replace(/_/g, ' ')} · ${alert.itemName} (${alert.sku}) · ${alert.quantity} on hand`;
        card.appendChild(makeElement('h3', '', message));
        card.appendChild(makeElement('p', '', `Raised ${alert.createdAt}${alert.acknowledgedBy ? ` · Acknowledged by ${alert.acknowledgedBy}` : ''}`));
        if (!alert.acknowledgedBy && hasRole('manager', 'inventory_manager', 'storekeeper')) {
            const button = makeElement('button', 'btn btn-outline', 'Acknowledge');
            button.type = 'button';
            button.addEventListener('click', async () => {
                try {
                    await request(`/api/admin/inventory/alerts/${alert.id}/acknowledge`, { method: 'PATCH', body: '{}' });
                    await loadInventoryPanel();
                } catch (error) {
                    showMessage(document.getElementById('inventoryDashboardMessage'), error.message, true);
                }
            });
            card.appendChild(button);
        }
        list.appendChild(card);
    });
}

function renderInventoryHistory(rows) {
    const body = document.getElementById('inventoryHistoryRows');
    body.replaceChildren();
    if (!rows.length) {
        const row = document.createElement('tr');
        const cell = makeElement('td', '', 'No stock movements match these filters.');
        cell.colSpan = 9;
        row.appendChild(cell);
        body.appendChild(row);
        return;
    }
    rows.forEach(entry => {
        const row = document.createElement('tr');
        [
            entry.createdAt, `${entry.itemName} (${entry.sku})`, entry.transactionType,
            entry.quantityBefore, entry.quantityChange, entry.quantityAfter,
            entry.department || '—',
            `${entry.actorUsername}${entry.referenceNumber ? ` · ${entry.referenceNumber}` : ''}`,
            entry.description || entry.reason || '—'
        ].forEach(value => row.appendChild(makeElement('td', '', value)));
        body.appendChild(row);
    });
}

async function loadInventoryPanel() {
    const loadingMessage = document.getElementById('inventoryDashboardMessage');
    showMessage(loadingMessage, 'Loading inventory records…', false);
    const canManage = hasRole('manager', 'inventory_manager');
    const canStockOut = hasRole('manager', 'inventory_manager', 'storekeeper', 'kitchen', 'housekeeping', 'maintenance');
    const itemForm = document.getElementById('inventoryItemForm');
    const categoryForm = document.getElementById('inventoryCategoryForm');
    const stockInForm = document.getElementById('inventoryStockInForm');
    const stockOutForm = document.getElementById('inventoryStockOutForm');
    itemForm.hidden = !canManage;
    categoryForm.hidden = !canManage;
    stockInForm.hidden = !canManage;
    stockOutForm.hidden = !canStockOut;
    document.getElementById('inventoryItemActiveWrap').hidden = !itemForm.elements.itemId.value;
    const departmentSelect = stockOutForm.elements.department;
    const departmentForRole = { kitchen: 'Kitchen', housekeeping: 'Housekeeping', maintenance: 'Maintenance' };
    if (departmentForRole[currentUser.role]) {
        departmentSelect.value = departmentForRole[currentUser.role];
        departmentSelect.disabled = true;
    } else {
        departmentSelect.disabled = false;
    }

    const searchForm = document.getElementById('inventorySearchForm');
    const search = inventoryQuery(searchForm);
    search.set('includeMeta', 'true');
    try {
        const [categories, filteredItems, activeItems, dashboard, alerts] = await Promise.all([
            request(`/api/admin/inventory/categories?${new URLSearchParams({ search: '' })}`),
            request(`/api/admin/inventory/items?${search}&page=${inventoryItemPage}&limit=50`),
            request('/api/admin/inventory/items?status=active&limit=200'),
            request(`/api/admin/inventory/dashboard?${new URLSearchParams({
                from: document.getElementById('inventoryDashboardFrom').value,
                to: document.getElementById('inventoryDashboardTo').value
            })}`),
            request('/api/admin/inventory/alerts')
        ]);
        loadedInventoryCategories = categories;
        loadedInventoryItems = filteredItems.items;
        activeInventoryItems = activeItems;
        loadedInventorySuppliers = hasRole('kitchen', 'housekeeping', 'maintenance')
            ? [] : await request('/api/admin/suppliers');
        populateInventorySelects();
        renderInventoryItems(loadedInventoryItems);
        document.getElementById('inventoryPageInfo').textContent = `Page ${inventoryItemPage}`;
        document.getElementById('inventoryPreviousPage').disabled = inventoryItemPage <= 1;
        document.getElementById('inventoryNextPage').disabled = !filteredItems.hasMore;
        renderInventoryCategories();
        renderInventoryDashboard({ ...dashboard, alerts });

        const historyParams = inventoryQuery(document.getElementById('inventoryHistoryFilter'));
        const history = await request(`/api/admin/inventory/stock-history?${historyParams}`);
        renderInventoryHistory(history);
        showMessage(loadingMessage, '', false);
    } catch (error) {
        showMessage(loadingMessage, error.message, true);
        throw error;
    }
}

function resetInventoryItemForm() {
    const form = document.getElementById('inventoryItemForm');
    form.reset();
    form.elements.itemId.value = '';
    form.elements.minimumStock.value = '0';
    form.elements.unitCost.value = '0';
    document.getElementById('inventoryItemFormTitle').textContent = 'Register inventory item';
    document.getElementById('inventoryItemActiveWrap').hidden = true;
    showMessage(document.getElementById('inventoryItemMessage'), '', false);
}

document.getElementById('inventoryItemForm').addEventListener('submit', async event => {
    event.preventDefault();
    const form = event.currentTarget;
    const values = new FormData(form);
    const id = values.get('itemId');
    const body = {
        name: values.get('name').trim(),
        sku: values.get('sku').trim(),
        categoryId: Number(values.get('categoryId')),
        unitOfMeasure: values.get('unitOfMeasure').trim(),
        minimumStock: Number(values.get('minimumStock')),
        maximumStock: values.get('maximumStock') === '' ? null : Number(values.get('maximumStock')),
        unitCost: Number(values.get('unitCost')),
        preferredSupplierId: values.get('preferredSupplierId') ? Number(values.get('preferredSupplierId')) : null,
        storageLocation: values.get('storageLocation').trim(),
        description: values.get('description').trim(),
        active: id ? values.get('active') === 'true' : true
    };
    try {
        const result = await request(id ? `/api/admin/inventory/items/${id}` : '/api/admin/inventory/items', {
            method: id ? 'PUT' : 'POST',
            body: JSON.stringify(body)
        });
        showMessage(document.getElementById('inventoryItemMessage'), id ? 'Inventory item updated.' : `Inventory item ${result.sku} created. Record initial stock through Stock in.`, false);
        resetInventoryItemForm();
        await loadInventoryPanel();
    } catch (error) {
        showMessage(document.getElementById('inventoryItemMessage'), error.message, true);
    }
});

document.getElementById('inventoryItemReset').addEventListener('click', resetInventoryItemForm);

document.getElementById('inventoryCategoryForm').addEventListener('submit', async event => {
    event.preventDefault();
    const form = event.currentTarget;
    const values = new FormData(form);
    const id = values.get('categoryId');
    try {
        await request(id ? `/api/admin/inventory/categories/${id}` : '/api/admin/inventory/categories', {
            method: id ? 'PUT' : 'POST',
            body: JSON.stringify({ name: values.get('name').trim(), description: values.get('description').trim() })
        });
        form.reset();
        showMessage(document.getElementById('inventoryCategoryMessage'), 'Category saved.', false);
        await loadInventoryPanel();
    } catch (error) {
        showMessage(document.getElementById('inventoryCategoryMessage'), error.message, true);
    }
});

document.getElementById('inventorySearchForm').addEventListener('submit', async event => {
    event.preventDefault();
    inventoryItemPage = 1;
    try {
        await loadInventoryPanel();
    } catch (error) {
        showMessage(document.getElementById('inventoryDashboardMessage'), error.message, true);
    }
});

document.getElementById('inventoryPreviousPage').addEventListener('click', async () => {
    if (inventoryItemPage <= 1) return;
    inventoryItemPage -= 1;
    try {
        await loadInventoryPanel();
    } catch (error) {
        showMessage(document.getElementById('inventoryDashboardMessage'), error.message, true);
    }
});

document.getElementById('inventoryNextPage').addEventListener('click', async () => {
    inventoryItemPage += 1;
    try {
        await loadInventoryPanel();
    } catch (error) {
        inventoryItemPage -= 1;
        showMessage(document.getElementById('inventoryDashboardMessage'), error.message, true);
    }
});

document.getElementById('inventoryDashboardFilter').addEventListener('submit', async event => {
    event.preventDefault();
    try {
        const params = new URLSearchParams({
            from: document.getElementById('inventoryDashboardFrom').value,
            to: document.getElementById('inventoryDashboardTo').value
        });
        const dashboard = await request(`/api/admin/inventory/dashboard?${params}`);
        const alerts = await request('/api/admin/inventory/alerts');
        renderInventoryDashboard({ ...dashboard, alerts });
    } catch (error) {
        showMessage(document.getElementById('inventoryDashboardMessage'), error.message, true);
    }
});

document.getElementById('inventoryChartMetric').addEventListener('change', renderInventoryActivityChart);

document.getElementById('inventoryHistoryFilter').addEventListener('submit', async event => {
    event.preventDefault();
    try {
        renderInventoryHistory(await request(`/api/admin/inventory/stock-history?${inventoryQuery(event.currentTarget)}`));
    } catch (error) {
        showMessage(document.getElementById('inventoryDashboardMessage'), error.message, true);
    }
});

document.getElementById('inventoryStockInForm').addEventListener('submit', async event => {
    event.preventDefault();
    const form = event.currentTarget;
    const values = new FormData(form);
    const message = document.getElementById('inventoryStockInMessage');
    try {
        await request('/api/admin/inventory/stock-in', {
            method: 'POST',
            body: JSON.stringify({
                itemId: Number(values.get('itemId')),
                quantity: Number(values.get('quantity')),
                unitCost: Number(values.get('unitCost')),
                transactionType: values.get('transactionType'),
                referenceNumber: values.get('referenceNumber').trim(),
                notes: values.get('notes').trim(),
                idempotencyKey: form.elements.idempotencyKey.value || (form.elements.idempotencyKey.value = inventoryUuid())
            })
        });
        form.reset();
        showMessage(message, 'Stock-in transaction recorded.', false);
        await Promise.all([loadInventoryPanel(), loadProcurementPanel()]);
    } catch (error) {
        showMessage(message, error.message, true);
    }
});

document.getElementById('inventoryStockOutForm').addEventListener('submit', async event => {
    event.preventDefault();
    const form = event.currentTarget;
    const values = new FormData(form);
    const message = document.getElementById('inventoryStockOutMessage');
    try {
        await request('/api/admin/inventory/stock-out', {
            method: 'POST',
            body: JSON.stringify({
                itemId: Number(values.get('itemId')),
                quantity: Number(values.get('quantity')),
                transactionType: values.get('transactionType'),
                department: form.elements.department.value,
                reason: values.get('reason').trim(),
                referenceNumber: values.get('referenceNumber').trim(),
                notes: values.get('notes').trim(),
                idempotencyKey: form.elements.idempotencyKey.value || (form.elements.idempotencyKey.value = inventoryUuid())
            })
        });
        form.reset();
        const departmentForRole = { kitchen: 'Kitchen', housekeeping: 'Housekeeping', maintenance: 'Maintenance' };
        if (departmentForRole[currentUser.role]) form.elements.department.value = departmentForRole[currentUser.role];
        showMessage(message, 'Stock-out transaction recorded.', false);
        await loadInventoryPanel();
    } catch (error) {
        showMessage(message, error.message, true);
    }
});

function renderInventoryReport(report) {
    lastInventoryReport = { type: report.type, from: report.from, to: report.to };
    const head = document.getElementById('inventoryReportHead');
    const body = document.getElementById('inventoryReportRows');
    head.replaceChildren();
    body.replaceChildren();
    const columns = report.rows.length ? Object.keys(report.rows[0]) : [];
    const header = document.createElement('tr');
    columns.forEach(column => header.appendChild(makeElement('th', '', column)));
    head.appendChild(header);
    if (!report.rows.length) {
        const row = document.createElement('tr');
        const cell = makeElement('td', '', 'No report rows for this selection.');
        cell.colSpan = Math.max(1, columns.length);
        row.appendChild(cell);
        body.appendChild(row);
        return;
    }
    report.rows.forEach(record => {
        const row = document.createElement('tr');
        columns.forEach(column => row.appendChild(makeElement('td', '', record[column] === null ? '' : String(record[column]))));
        body.appendChild(row);
    });
}

document.getElementById('inventoryReportForm').addEventListener('submit', async event => {
    event.preventDefault();
    try {
        renderInventoryReport(await request(`/api/admin/inventory/reports?${inventoryQuery(event.currentTarget)}`));
    } catch (error) {
        showMessage(document.getElementById('inventoryDashboardMessage'), error.message, true);
    }
});

document.getElementById('inventoryExportBtn').addEventListener('click', () => {
    const form = document.getElementById('inventoryReportForm');
    const params = inventoryQuery(form);
    if (!params.get('type') && lastInventoryReport.type) params.set('type', lastInventoryReport.type);
    if (!params.get('from') && lastInventoryReport.from) params.set('from', lastInventoryReport.from);
    if (!params.get('to') && lastInventoryReport.to) params.set('to', lastInventoryReport.to);
    window.location.href = `/api/admin/inventory/reports/export?${params}`;
});

document.getElementById('inventoryPrintBtn').addEventListener('click', () => {
    document.body.classList.add('printing-inventory-report');
    window.print();
});
window.addEventListener('afterprint', () => document.body.classList.remove('printing-inventory-report'));

function populateSupplierSelects() {
    const allSuppliers = loadedInventorySuppliers
        .map(supplier => ({
            value: supplier.id,
            label: `${supplier.companyName}${supplier.active ? '' : ' (inactive)'}`
        }));
    const activeSuppliers = loadedInventorySuppliers
        .filter(supplier => supplier.active)
        .map(supplier => ({ value: supplier.id, label: supplier.companyName }));
    replaceSelectOptions(document.getElementById('purchaseOrderSupplier'), activeSuppliers, 'Choose supplier');
    replaceSelectOptions(document.getElementById('supplierInvoiceSupplier'), allSuppliers, 'Choose supplier');
    replaceSelectOptions(document.getElementById('supplierInvoiceFilterSupplier'), allSuppliers, 'All suppliers');
    const orderOptions = loadedPurchaseOrders
        .filter(order => ['approved', 'partially_received'].includes(order.status))
        .map(order => ({ value: order.id, label: `${order.poNumber} · ${order.supplierName} · ${order.status}` }));
    replaceSelectOptions(document.getElementById('goodsReceivingOrder'), orderOptions, 'Choose approved order');
    const invoices = loadedSupplierInvoices
        .filter(invoice => invoice.remainingBalance > 0)
        .map(invoice => ({ value: invoice.id, label: `${invoice.invoiceNumber} · ${invoice.supplierName} · balance ${formatEtb(invoice.remainingBalance)}` }));
    replaceSelectOptions(document.getElementById('supplierPaymentInvoice'), invoices, 'Choose unpaid invoice');
    const invoiceOrderOptions = loadedPurchaseOrders.map(order => ({
        value: order.id, label: `${order.poNumber} · ${order.supplierName}`
    }));
    replaceSelectOptions(document.getElementById('supplierInvoiceOrder'), invoiceOrderOptions, 'No linked order');
}

function addPurchaseOrderLine() {
    const container = document.getElementById('purchaseOrderLines');
    const form = document.getElementById('purchaseOrderForm');
    form.elements.idempotencyKey.value = '';
    const row = makeElement('div', 'inventory-form-line');
    const item = document.createElement('select');
    item.setAttribute('aria-label', 'Purchase order inventory item');
    item.required = true;
    replaceSelectOptions(item, activeInventoryItems.map(entry => ({
        value: entry.id, label: `${entry.name} (${entry.sku})`
    })), 'Choose inventory item');
    const quantity = document.createElement('input');
    quantity.type = 'number';
    quantity.min = '0.001';
    quantity.step = '0.001';
    quantity.required = true;
    quantity.placeholder = 'Quantity';
    quantity.setAttribute('aria-label', 'Ordered quantity');
    const price = document.createElement('input');
    price.type = 'number';
    price.min = '0.01';
    price.step = '0.01';
    price.required = true;
    price.placeholder = 'Unit price (ETB)';
    price.setAttribute('aria-label', 'Purchase unit price');
    const remove = makeElement('button', 'btn btn-outline', 'Remove');
    remove.type = 'button';
    remove.addEventListener('click', () => {
    if (container.children.length > 1) {
        form.elements.idempotencyKey.value = '';
        row.remove();
    }
    });
    row.append(item, quantity, price, remove);
    container.appendChild(row);
}

document.getElementById('addPurchaseOrderLine').addEventListener('click', addPurchaseOrderLine);

function renderSuppliers(suppliers) {
    const list = document.getElementById('supplierList');
    if (!suppliers.length) return showEmpty(list, 'No suppliers match this search.');
    list.replaceChildren();
    suppliers.forEach(supplier => {
        const card = makeElement('article', 'admin-card');
        card.appendChild(makeElement('h3', '', supplier.companyName));
        card.appendChild(makeElement('p', '', `${supplier.contactPerson || 'No contact'} · ${supplier.phone || 'No phone'} · ${supplier.email || 'No email'}`));
        card.appendChild(makeElement('p', '', `${supplier.category || 'Uncategorized'} · ${supplier.paymentTerms || 'Payment terms not set'} · ${supplier.active ? 'Active' : 'Inactive'}`));
        const actions = makeElement('div', 'admin-card-actions');
        if (hasRole('manager', 'purchasing_officer')) {
            const edit = makeElement('button', 'btn btn-outline', 'Edit');
            edit.type = 'button';
            edit.addEventListener('click', () => editSupplier(supplier));
            actions.appendChild(edit);
        }
        const history = makeElement('button', 'btn btn-outline', 'Purchase history');
        history.type = 'button';
        history.addEventListener('click', () => loadSupplierPurchaseHistory(supplier));
        actions.appendChild(history);
        card.appendChild(actions);
        list.appendChild(card);
    });
}

function editSupplier(supplier) {
    const form = document.getElementById('supplierForm');
    form.elements.supplierId.value = supplier.id;
    form.elements.companyName.value = supplier.companyName;
    form.elements.contactPerson.value = supplier.contactPerson;
    form.elements.phone.value = supplier.phone;
    form.elements.email.value = supplier.email;
    form.elements.physicalAddress.value = supplier.physicalAddress;
    form.elements.taxId.value = supplier.taxId || '';
    form.elements.category.value = supplier.category;
    form.elements.paymentTerms.value = supplier.paymentTerms;
    form.elements.notes.value = supplier.notes;
    form.elements.active.value = String(supplier.active);
    document.getElementById('supplierFormTitle').textContent = `Edit supplier · ${supplier.companyName}`;
    document.getElementById('supplierActiveWrap').hidden = false;
    form.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

async function loadSupplierPurchaseHistory(supplier) {
    const container = document.getElementById('supplierPurchaseHistory');
    try {
        const history = await request(`/api/admin/suppliers/${supplier.id}/purchases`);
        container.hidden = false;
        container.replaceChildren(makeElement('h3', '', `Purchase history · ${supplier.companyName}`));
        if (!history.orders.length && !history.invoices.length) {
            container.appendChild(makeElement('p', 'admin-empty', 'No purchase orders or invoices recorded.'));
        }
        history.orders.forEach(order => {
            container.appendChild(makeElement('p', '', `${order.poNumber} · ${order.status} · ${formatEtb(order.grandTotal)} · ${order.orderedAt}`));
        });
        history.invoices.forEach(invoice => {
            container.appendChild(makeElement('p', '', `Invoice ${invoice.invoiceNumber} · ${formatEtb(invoice.invoiceAmount)} · paid ${formatEtb(invoice.amountPaid)} · ${invoice.invoiceDate}`));
        });
    } catch (error) {
        showMessage(document.getElementById('supplierMessage'), error.message, true);
    }
}

async function loadReceivingLines(orderId) {
    const container = document.getElementById('goodsReceivingLines');
    container.replaceChildren();
    if (!orderId) {
        container.appendChild(makeElement('p', '', 'Select an approved order to load its outstanding items.'));
        return;
    }
    const order = await request(`/api/admin/purchase-orders/${orderId}`);
    order.items.filter(item => item.remainingQuantity > 0).forEach(item => {
        const row = makeElement('div', 'inventory-receiving-line');
        row.dataset.poItemId = String(item.id);
        row.dataset.remaining = String(item.remainingQuantity);
        row.appendChild(makeElement('strong', '', `${item.itemName} (${item.sku}) · remaining ${item.remainingQuantity}`));
        const received = document.createElement('input');
        received.type = 'number';
        received.min = '0';
        received.max = String(item.remainingQuantity);
        received.step = '0.001';
        received.value = '0';
        received.setAttribute('aria-label', `Accepted quantity for ${item.itemName}`);
        const damaged = document.createElement('input');
        damaged.type = 'number';
        damaged.min = '0';
        damaged.max = String(item.remainingQuantity);
        damaged.step = '0.001';
        damaged.value = '0';
        damaged.setAttribute('aria-label', `Damaged quantity for ${item.itemName}`);
        row.append(received, damaged);
        container.appendChild(row);
    });
    if (!container.children.length) container.appendChild(makeElement('p', '', 'No outstanding quantities remain on this order.'));
}

function renderPurchaseOrders(orders) {
    const list = document.getElementById('purchaseOrderList');
    if (!orders.length) return showEmpty(list, 'No purchase orders match this filter.');
    list.replaceChildren();
    orders.forEach(order => {
        const card = makeElement('article', 'admin-card');
        card.appendChild(makeElement('h3', '', `${order.poNumber} · ${order.status.replace(/_/g, ' ')}`));
        card.appendChild(makeElement('p', '', `${order.supplierName} · ${formatEtb(order.grandTotal)} · ${order.lineCount} line(s) · ${order.orderedAt}`));
        card.appendChild(makeElement('p', '', `Ordered ${order.orderedQuantity} · received ${order.receivedQuantity} · damaged ${order.damagedQuantity}${order.actualReceivingDate ? ` · last receipt ${order.actualReceivingDate}` : ''} · supplier payments ${order.paymentStatus.replace(/_/g, ' ')}`));
        const actions = makeElement('div', 'admin-card-actions');
        const details = makeElement('button', 'btn btn-outline', 'Details');
        details.type = 'button';
        details.addEventListener('click', async () => {
            try {
                const full = await request(`/api/admin/purchase-orders/${order.id}`);
                const lines = full.items.map(item => `${item.itemName}: ordered ${item.orderedQuantity}, accounted ${item.accountedQuantity}`).join(' · ');
                card.appendChild(makeElement('p', '', lines));
            } catch (error) {
                showMessage(document.getElementById('purchaseOrderMessage'), error.message, true);
            }
        });
        actions.appendChild(details);
        if (order.status === 'draft' && order.createdBy === currentUser.username &&
            hasRole('manager', 'purchasing_officer')) {
            const submit = makeElement('button', 'btn btn-primary', 'Submit for approval');
            submit.type = 'button';
            submit.addEventListener('click', async () => {
                try {
                    await request(`/api/admin/purchase-orders/${order.id}/submit`, { method: 'POST', body: '{}' });
                    await loadProcurementPanel();
                } catch (error) {
                    showMessage(document.getElementById('purchaseOrderMessage'), error.message, true);
                }
            });
            actions.appendChild(submit);
        }
        if (order.status === 'pending_approval' &&
            hasRole('manager', 'inventory_manager') && order.createdBy !== currentUser.username) {
            const approve = makeElement('button', 'btn btn-primary', 'Approve');
            approve.type = 'button';
            approve.addEventListener('click', () => decidePurchaseOrder(order.id, 'approved'));
            const reject = makeElement('button', 'btn btn-outline', 'Reject');
            reject.type = 'button';
            reject.addEventListener('click', () => decidePurchaseOrder(order.id, 'rejected'));
            actions.append(approve, reject);
        }
        if (['approved', 'partially_received'].includes(order.status) &&
            hasRole('manager', 'storekeeper')) {
            const receive = makeElement('button', 'btn btn-primary', 'Receive goods');
            receive.type = 'button';
            receive.addEventListener('click', async () => {
                const select = document.getElementById('goodsReceivingOrder');
                select.value = String(order.id);
                await loadReceivingLines(order.id);
                document.getElementById('goodsReceivingForm').scrollIntoView({ behavior: 'smooth', block: 'start' });
            });
            actions.appendChild(receive);
        }
        if (['draft', 'pending_approval', 'approved', 'rejected'].includes(order.status) &&
            (order.createdBy === currentUser.username || hasRole('manager'))) {
            const cancel = makeElement('button', 'btn btn-outline', 'Cancel order');
            cancel.type = 'button';
            cancel.addEventListener('click', async () => {
                if (!(await openAdminConfirmDialog(`Cancel ${order.poNumber}?`, 'Cancel Purchase Order', 'Cancel PO'))) return;
                try {
                    await request(`/api/admin/purchase-orders/${order.id}/cancel`, { method: 'POST', body: '{}' });
                    await loadProcurementPanel();
                } catch (error) {
                    showMessage(document.getElementById('purchaseOrderMessage'), error.message, true);
                }
            });
            actions.appendChild(cancel);
        }
        card.appendChild(actions);
        list.appendChild(card);
    });
}

async function decidePurchaseOrder(id, decision) {
    let reason = '';
    if (decision === 'rejected') {
        reason = await openAdminPromptDialog('Enter a reason for rejecting this purchase order:', 'Reject Purchase Order', 'Rejection reason...');
        if (!reason.trim()) return;
    }
    try {
        await request(`/api/admin/purchase-orders/${id}/decision`, {
            method: 'POST',
            body: JSON.stringify({ decision, reason: reason.trim() })
        });
        await loadProcurementPanel();
    } catch (error) {
        showMessage(document.getElementById('purchaseOrderMessage'), error.message, true);
    }
}

function renderSupplierInvoices(invoices) {
    const list = document.getElementById('supplierInvoiceList');
    if (!invoices.length) return showEmpty(list, 'No supplier invoices match this filter.');
    list.replaceChildren();
    invoices.forEach(invoice => {
        const card = makeElement('article', 'admin-card');
        card.appendChild(makeElement('h3', '', `${invoice.invoiceNumber} · ${invoice.paymentStatus.replace(/_/g, ' ')}`));
        card.appendChild(makeElement('p', '', `${invoice.supplierName} · Invoice ${formatEtb(invoice.invoiceAmount)} · Paid ${formatEtb(invoice.amountPaid)} · Balance ${formatEtb(invoice.remainingBalance)}`));
        card.appendChild(makeElement('p', '', `Invoice date ${invoice.invoiceDate}${invoice.dueDate ? ` · Due ${invoice.dueDate}` : ''}${invoice.poNumber ? ` · ${invoice.poNumber}` : ''}`));
        const payments = makeElement('button', 'btn btn-outline', 'Payment history');
        payments.type = 'button';
        payments.addEventListener('click', () => loadSupplierPaymentHistory(invoice));
        card.appendChild(payments);
        list.appendChild(card);
    });
}

async function loadSupplierPaymentHistory(invoice) {
    const container = document.getElementById('supplierPaymentHistory');
    try {
        const result = await request(`/api/admin/supplier-invoices/${invoice.id}/payments`);
        container.hidden = false;
        container.replaceChildren(makeElement('h3', '', `Payments · ${result.invoice.invoiceNumber} · ${result.invoice.supplierName}`));
        if (!result.payments.length) {
            container.appendChild(makeElement('p', 'admin-empty', 'No supplier payments have been recorded for this invoice.'));
            return;
        }
        result.payments.forEach(payment => {
            container.appendChild(makeElement('p', '', `${payment.paymentDate} · ${formatEtb(payment.amount)} · ${payment.paymentMethod} · ${payment.recordedBy}${payment.referenceNumber ? ` · Ref ${payment.referenceNumber}` : ''}${payment.notes ? ` · ${payment.notes}` : ''}`));
        });
    } catch (error) {
        showMessage(document.getElementById('supplierPaymentMessage'), error.message, true);
    }
}

async function loadProcurementPanel() {
    const canPurchase = hasRole('manager', 'purchasing_officer');
    const canReceive = hasRole('manager', 'storekeeper');
    const canAccount = hasRole('manager', 'accountant');
    document.getElementById('supplierForm').hidden = !canPurchase;
    document.getElementById('purchaseOrderForm').hidden = !canPurchase;
    document.getElementById('goodsReceivingForm').hidden = !canReceive;
    document.getElementById('supplierInvoiceForm').hidden = !canAccount;
    document.getElementById('supplierPaymentForm').hidden = !canAccount;
    document.getElementById('supplierActiveWrap').hidden =
        !document.getElementById('supplierForm').elements.supplierId.value;

    const supplierSearch = inventoryQuery(document.getElementById('supplierSearchForm'));
    const orderFilter = inventoryQuery(document.getElementById('purchaseOrderFilter'));
    const [suppliers, orders] = await Promise.all([
        request(`/api/admin/suppliers?${supplierSearch}`),
        request(`/api/admin/purchase-orders?${orderFilter}`)
    ]);
    loadedInventorySuppliers = suppliers;
    loadedPurchaseOrders = orders;
    if (canAccount) {
        const invoiceFilter = inventoryQuery(document.getElementById('supplierInvoiceFilter'));
        loadedSupplierInvoices = await request(`/api/admin/supplier-invoices?${invoiceFilter}`);
    } else {
        loadedSupplierInvoices = [];
    }
    populateInventorySelects();
    populateSupplierSelects();
    renderSuppliers(suppliers);
    renderPurchaseOrders(orders);
    if (canAccount) renderSupplierInvoices(loadedSupplierInvoices);
    const initialLines = document.getElementById('purchaseOrderLines');
    if (!initialLines.children.length) addPurchaseOrderLine();
    if (canReceive && document.getElementById('goodsReceivingOrder').value) {
        await loadReceivingLines(document.getElementById('goodsReceivingOrder').value);
    }
}

function resetSupplierForm() {
    const form = document.getElementById('supplierForm');
    form.reset();
    form.elements.supplierId.value = '';
    document.getElementById('supplierFormTitle').textContent = 'Register supplier';
    document.getElementById('supplierActiveWrap').hidden = true;
}

document.getElementById('supplierReset').addEventListener('click', resetSupplierForm);

document.getElementById('supplierForm').addEventListener('submit', async event => {
    event.preventDefault();
    const form = event.currentTarget;
    const values = new FormData(form);
    const id = values.get('supplierId');
    const body = {
        companyName: values.get('companyName').trim(),
        contactPerson: values.get('contactPerson').trim(),
        phone: values.get('phone').trim(),
        email: values.get('email').trim(),
        physicalAddress: values.get('physicalAddress').trim(),
        taxId: values.get('taxId').trim(),
        category: values.get('category').trim(),
        paymentTerms: values.get('paymentTerms').trim(),
        notes: values.get('notes').trim(),
        active: id ? values.get('active') === 'true' : true
    };
    try {
        await request(id ? `/api/admin/suppliers/${id}` : '/api/admin/suppliers', {
            method: id ? 'PUT' : 'POST', body: JSON.stringify(body)
        });
        showMessage(document.getElementById('supplierMessage'), 'Supplier profile saved.', false);
        resetSupplierForm();
        await loadProcurementPanel();
    } catch (error) {
        showMessage(document.getElementById('supplierMessage'), error.message, true);
    }
});

document.getElementById('supplierSearchForm').addEventListener('submit', async event => {
    event.preventDefault();
    try {
        const params = inventoryQuery(event.currentTarget);
        renderSuppliers(await request(`/api/admin/suppliers?${params}`));
    } catch (error) {
        showMessage(document.getElementById('supplierMessage'), error.message, true);
    }
});

document.getElementById('purchaseOrderForm').addEventListener('submit', async event => {
    event.preventDefault();
    const form = event.currentTarget;
    const values = new FormData(form);
    const items = Array.from(document.getElementById('purchaseOrderLines').children).map(row => ({
        itemId: Number(row.querySelector('select').value),
        quantity: Number(row.querySelectorAll('input')[0].value),
        unitCost: Number(row.querySelectorAll('input')[1].value)
    }));
    try {
        const result = await request('/api/admin/purchase-orders', {
            method: 'POST',
            body: JSON.stringify({
                supplierId: Number(values.get('supplierId')),
                taxRate: Number(values.get('taxRate') || 0),
                expectedDeliveryDate: values.get('expectedDeliveryDate') || null,
                notes: values.get('notes').trim(),
                idempotencyKey: form.elements.idempotencyKey.value || (form.elements.idempotencyKey.value = inventoryUuid()),
                items
            })
        });
        form.reset();
        document.getElementById('purchaseOrderLines').replaceChildren();
        addPurchaseOrderLine();
        showMessage(document.getElementById('purchaseOrderMessage'), `Draft ${result.poNumber} saved · ${formatEtb(result.grandTotal)} including tax. Submit it for approval when ready.`, false);
        await loadProcurementPanel();
    } catch (error) {
        showMessage(document.getElementById('purchaseOrderMessage'), error.message, true);
    }
});

document.getElementById('purchaseOrderFilter').addEventListener('submit', async event => {
    event.preventDefault();
    try {
        const params = inventoryQuery(event.currentTarget);
        renderPurchaseOrders(await request(`/api/admin/purchase-orders?${params}`));
    } catch (error) {
        showMessage(document.getElementById('purchaseOrderMessage'), error.message, true);
    }
});

document.getElementById('goodsReceivingOrder').addEventListener('change', async event => {
    try {
        document.getElementById('goodsReceivingForm').elements.idempotencyKey.value = '';
        await loadReceivingLines(event.currentTarget.value);
    } catch (error) {
        showMessage(document.getElementById('goodsReceivingMessage'), error.message, true);
    }
});

document.getElementById('goodsReceivingForm').addEventListener('submit', async event => {
    event.preventDefault();
    const form = event.currentTarget;
    const orderId = Number(form.elements.purchaseOrderId.value);
    const items = Array.from(document.querySelectorAll('#goodsReceivingLines [data-po-item-id]'))
        .map(row => ({
            purchaseOrderItemId: Number(row.dataset.poItemId),
            receivedQuantity: Number(row.querySelectorAll('input')[0].value),
            damagedQuantity: Number(row.querySelectorAll('input')[1].value)
        }))
        .filter(item => item.receivedQuantity > 0 || item.damagedQuantity > 0);
    if (!items.length) {
        showMessage(document.getElementById('goodsReceivingMessage'), 'Enter at least one received or damaged quantity.', true);
        return;
    }
    try {
        const result = await request(`/api/admin/purchase-orders/${orderId}/receive`, {
            method: 'POST',
            body: JSON.stringify({
                idempotencyKey: form.elements.idempotencyKey.value || (form.elements.idempotencyKey.value = inventoryUuid()),
                notes: form.elements.notes.value.trim(),
                items
            })
        });
        form.elements.idempotencyKey.value = '';
        showMessage(document.getElementById('goodsReceivingMessage'), `${result.grnNumber} recorded. Order status: ${result.status || 'already processed'}.`, false);
        await Promise.all([loadProcurementPanel(), loadInventoryPanel()]);
    } catch (error) {
        showMessage(document.getElementById('goodsReceivingMessage'), error.message, true);
    }
});

document.getElementById('supplierInvoiceForm').addEventListener('submit', async event => {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    try {
        const result = await request('/api/admin/supplier-invoices', {
            method: 'POST',
            body: JSON.stringify({
                supplierId: Number(values.get('supplierId')),
                purchaseOrderId: values.get('purchaseOrderId') ? Number(values.get('purchaseOrderId')) : null,
                invoiceNumber: values.get('invoiceNumber').trim(),
                invoiceAmount: Number(values.get('invoiceAmount')),
                invoiceDate: values.get('invoiceDate'),
                dueDate: values.get('dueDate') || null,
                notes: values.get('notes').trim()
            })
        });
        event.currentTarget.reset();
        initDefaultDates();
        showMessage(document.getElementById('supplierInvoiceMessage'), `Invoice recorded as unpaid · balance ${formatEtb(result.remainingBalance)}.`, false);
        await loadProcurementPanel();
    } catch (error) {
        showMessage(document.getElementById('supplierInvoiceMessage'), error.message, true);
    }
});

document.getElementById('supplierInvoiceFilter').addEventListener('submit', async event => {
    event.preventDefault();
    try {
        const params = inventoryQuery(event.currentTarget);
        loadedSupplierInvoices = await request(`/api/admin/supplier-invoices?${params}`);
        renderSupplierInvoices(loadedSupplierInvoices);
        populateSupplierSelects();
    } catch (error) {
        showMessage(document.getElementById('supplierInvoiceMessage'), error.message, true);
    }
});

document.getElementById('supplierPaymentForm').addEventListener('submit', async event => {
    event.preventDefault();
    const form = event.currentTarget;
    const values = new FormData(form);
    try {
        const result = await request(`/api/admin/supplier-invoices/${values.get('invoiceId')}/payments`, {
            method: 'POST',
            body: JSON.stringify({
                amount: Number(values.get('amount')),
                paymentDate: values.get('paymentDate'),
                paymentMethod: values.get('paymentMethod'),
                referenceNumber: values.get('referenceNumber').trim(),
                notes: values.get('notes').trim(),
                idempotencyKey: form.elements.idempotencyKey.value || (form.elements.idempotencyKey.value = inventoryUuid())
            })
        });
        form.reset();
        initDefaultDates();
        showMessage(document.getElementById('supplierPaymentMessage'), `Payment recorded. Remaining balance: ${formatEtb(result.remainingBalance)} (${result.paymentStatus.replace(/_/g, ' ')}).`, false);
        await loadProcurementPanel();
    } catch (error) {
        showMessage(document.getElementById('supplierPaymentMessage'), error.message, true);
    }
});

document.getElementById('mntFilterStatus').addEventListener('change', renderMaintenanceTickets);
document.getElementById('mntFilterPriority').addEventListener('change', renderMaintenanceTickets);

document.getElementById('mntReportFilterForm').addEventListener('submit', async event => {
    event.preventDefault();
    try {
        await loadMaintenanceReport();
    } catch (error) {
        showMessage(dashboardMessage, error.message, true);
    }
});

document.getElementById('mntTicketForm').addEventListener('submit', async event => {
    event.preventDefault();
    const form = event.currentTarget;
    const values = new FormData(form);
    const message = document.getElementById('mntTicketMessage');
    try {
        const result = await request('/api/admin/maintenance/tickets', {
            method: 'POST',
            body: JSON.stringify({
                title: values.get('title').trim(),
                maintenanceType: values.get('maintenanceType'),
                issueCategory: values.get('issueCategory'),
                priority: values.get('priority'),
                roomId: values.get('roomId') ? Number(values.get('roomId')) : null,
                equipmentId: values.get('equipmentId') ? Number(values.get('equipmentId')) : null,
                locationLabel: values.get('locationLabel').trim(),
                assignedStaffId: values.get('assignedStaffId') ? Number(values.get('assignedStaffId')) : null,
                scheduledDate: values.get('scheduledDate') || null,
                estimatedCost: Number(values.get('estimatedCost') || 0),
                takesRoomOffline: document.getElementById('mntTakeOffline').checked,
                description: values.get('description').trim()
            })
        });
        form.reset();
        initDefaultDates();
        showMessage(message, `Maintenance ticket ${result.ticketNumber} created (${result.status}).`, false);
        await refreshOperationalPanels();
    } catch (error) {
        showMessage(message, error.message, true);
    }
});

document.getElementById('mntEquipmentForm').addEventListener('submit', async event => {
    event.preventDefault();
    const form = event.currentTarget;
    const values = new FormData(form);
    const message = document.getElementById('mntEquipmentMessage');
    try {
        const result = await request('/api/admin/maintenance/equipment', {
            method: 'POST',
            body: JSON.stringify({
                assetCode: values.get('assetCode').trim(),
                name: values.get('name').trim(),
                category: values.get('category'),
                roomId: values.get('roomId') ? Number(values.get('roomId')) : null,
                locationLabel: values.get('locationLabel').trim(),
                serialNumber: values.get('serialNumber').trim(),
                status: values.get('status'),
                lastServiceDate: values.get('lastServiceDate') || null,
                nextServiceDate: values.get('nextServiceDate') || null,
                serviceIntervalDays: values.get('serviceIntervalDays') ? Number(values.get('serviceIntervalDays')) : null
            })
        });
        form.reset();
        showMessage(message, `Equipment ${result.assetCode} registered.`, false);
        await refreshOperationalPanels();
    } catch (error) {
        showMessage(message, error.message, true);
    }
});

document.getElementById('generatePreventiveBtn').addEventListener('click', async () => {
    const message = document.getElementById('mntPreventiveMessage');
    try {
        const res = await request('/api/admin/maintenance/preventive/generate', { method: 'POST', body: '{}' });
        showMessage(message, res.createdCount ? `Generated ${res.createdCount} preventive ticket(s).` : 'No overdue preventive equipment requiring new tickets.', false);
        await refreshOperationalPanels();
    } catch (error) {
        showMessage(message, error.message, true);
    }
});

function renderOperationsArrivals() {
    const list = document.getElementById('opArrivalsList');
    if (!list || !loadedOperationsData) return;
    const term = (document.getElementById('opArrivalSearch')?.value || '').trim().toLowerCase();
    const rows = (loadedOperationsData.arrivals || []).filter(item =>
        !term ||
        item.bookingReference.toLowerCase().includes(term) ||
        item.customerName.toLowerCase().includes(term) ||
        item.roomType.toLowerCase().includes(term)
    );
    if (!rows.length) {
        showEmpty(list, 'No pending or confirmed arrivals require check-in right now.');
        return;
    }
    list.replaceChildren();
    rows.forEach(booking => {
        const card = makeElement('article', 'admin-card');
        card.appendChild(makeElement('h3', '', `${booking.bookingReference} · ${booking.customerName}${booking.isExpectedToday ? ' · EXPECTED TODAY' : ''}`));
        card.appendChild(makeElement('p', '', `${booking.roomType} · ${booking.floor} · ${booking.checkIn} to ${booking.checkOut} · Booking status: ${booking.status} · Payment: ${booking.paymentStatus}`));
        card.appendChild(makeElement('p', '', `Phone: ${booking.phone} · Rooms/beds: ${booking.roomCount} · Assigned: ${booking.assignedRooms.length ? booking.assignedRooms.join(', ') : 'None yet'}`));

        const pickerBox = makeElement('div', 'admin-room-assignment');
        let readRooms = () => undefined;
        const loadBtn = makeElement('button', 'btn btn-outline', 'Select clean room(s)');
        loadBtn.type = 'button';
        loadBtn.addEventListener('click', async () => {
            loadBtn.disabled = true;
            try {
                const availableRooms = await request(`/api/admin/bookings/${encodeURIComponent(booking.bookingReference)}/available-rooms`);
                readRooms = renderRoomAssignmentPicker(pickerBox, availableRooms, booking.assignedRooms, booking.roomCount);
            } catch (error) {
                showMessage(dashboardMessage, error.message, true);
            } finally {
                loadBtn.disabled = false;
            }
        });
        pickerBox.appendChild(loadBtn);
        card.appendChild(pickerBox);

        const actions = makeElement('div', 'admin-card-actions');
        const checkInBtn = makeElement('button', 'btn btn-primary', booking.status === 'confirmed' ? 'Check in guest' : 'Confirm in Bookings first');
        checkInBtn.type = 'button';
        checkInBtn.disabled = booking.status !== 'confirmed';
        checkInBtn.addEventListener('click', async () => {
            const chosenRooms = readRooms();
            const assignedSummary = chosenRooms ? chosenRooms.join(', ') : (booking.assignedRooms.join(', ') || 'auto/floor');
            if (!(await openAdminConfirmDialog(`Check in ${booking.customerName} (${booking.bookingReference}) into ${assignedSummary}?`, 'Confirm Guest Check-In', 'Check In'))) return;
            checkInBtn.disabled = true;
            try {
                const payload = chosenRooms !== undefined ? { roomNumbers: chosenRooms } : {};
                const res = await request(`/api/admin/operations/check-in/${encodeURIComponent(booking.bookingReference)}`, {
                    method: 'POST',
                    body: JSON.stringify(payload)
                });
                showMessage(dashboardMessage, `${booking.bookingReference} checked in by ${res.checkedInBy} at ${res.checkedInAt}.`, false);
                await refreshOperationalPanels();
            } catch (error) {
                showMessage(dashboardMessage, error.message, true);
            } finally {
                checkInBtn.disabled = booking.status !== 'confirmed';
            }
        });
        actions.appendChild(checkInBtn);
        card.appendChild(actions);
        list.appendChild(card);
    });
}

function renderOperationsInHouse() {
    const list = document.getElementById('opInHouseList');
    if (!list || !loadedOperationsData) return;
    const term = (document.getElementById('opInHouseSearch')?.value || '').trim().toLowerCase();
    const rows = (loadedOperationsData.inHouse || []).filter(item =>
        !term ||
        item.bookingReference.toLowerCase().includes(term) ||
        item.customerName.toLowerCase().includes(term)
    );
    if (!rows.length) {
        showEmpty(list, 'No guests are currently checked in.');
        return;
    }
    list.replaceChildren();
    rows.forEach(booking => {
        const card = makeElement('article', 'admin-card');
        card.appendChild(makeElement('h3', '', `${booking.bookingReference} · ${booking.customerName}${booking.isExpectedDepartureToday ? ' · DEPARTING TODAY' : ''}`));
        card.appendChild(makeElement('p', '', `${booking.roomType} · ${booking.floor} · Rooms: ${booking.assignedRooms.length ? booking.assignedRooms.join(', ') : 'Unnumbered'} · Stay: ${booking.checkIn} to ${booking.checkOut}`));
        card.appendChild(makeElement('p', '', `Checked in: ${booking.checkedInAt || booking.checkIn}${booking.checkedInBy ? ` by ${booking.checkedInBy}` : ''} · Payment: ${booking.paymentStatus} · Paid: ${formatEtb(booking.netPaid)} · Booking balance: ${formatEtb(booking.balanceDue)}${booking.linkedOrderTotal ? ` · Linked F&B: ${formatEtb(booking.linkedOrderTotal)}` : ''}`));

        const actions = makeElement('div', 'admin-card-actions');
        const invoiceBtn = makeElement('button', 'btn btn-outline', 'Final invoice');
        invoiceBtn.type = 'button';
        invoiceBtn.addEventListener('click', () => {
            activateTab('bookings');
            openBookingInvoice(booking.bookingReference);
        });
        const checkOutBtn = makeElement('button', 'btn btn-primary', 'Check out guest');
        checkOutBtn.type = 'button';
        checkOutBtn.addEventListener('click', async () => {
            checkOutBtn.disabled = true;
            try {
                const settlement = await request(`/api/admin/operations/settlement/${encodeURIComponent(booking.bookingReference)}`);
                const promptMsg = settlement.combinedBalanceDue > 0
                    ? `Check out ${booking.customerName} (${booking.bookingReference}) with an UNPAID balance of ${formatEtb(settlement.combinedBalanceDue)}? Payment status will remain unpaid until recorded.`
                    : `Confirm check-out for ${booking.customerName} (${booking.bookingReference})? Rooms will be marked dirty for housekeeping.`;
                if (!(await openAdminConfirmDialog(promptMsg, 'Confirm Guest Check-Out', 'Complete Check-Out'))) return;
                const res = await request(`/api/admin/operations/check-out/${encodeURIComponent(booking.bookingReference)}`, {
                    method: 'POST',
                    body: JSON.stringify({ confirmOutstandingBalance: true })
                });
                showMessage(
                    dashboardMessage,
                    `${booking.bookingReference} checked out by ${res.checkedOutBy}. Payment status remains '${res.paymentStatus}'.`,
                    false
                );
                await refreshOperationalPanels();
            } catch (error) {
                showMessage(dashboardMessage, error.message, true);
            } finally {
                checkOutBtn.disabled = false;
            }
        });
        actions.append(invoiceBtn, checkOutBtn);
        card.appendChild(actions);
        list.appendChild(card);
    });
}

function renderOperationsRoomBoard() {
    const board = document.getElementById('opRoomStatusBoard');
    if (!board || !loadedOperationsData) return;
    const term = (document.getElementById('opRoomBoardSearch')?.value || '').trim().toLowerCase();
    const floorFilter = document.getElementById('opRoomBoardFloor')?.value || '';
    const opFilter = document.getElementById('opRoomBoardStatus')?.value || '';
    const filtered = (loadedOperationsData.rooms || []).filter(room =>
        (!floorFilter || room.floor === floorFilter) &&
        (!opFilter || room.operationalStatus === opFilter) &&
        (!term || room.roomNumber.toLowerCase().includes(term) || room.roomType.toLowerCase().includes(term))
    );
    if (!filtered.length) {
        showEmpty(board, 'No rooms match the selected room board filters.');
        return;
    }
    board.replaceChildren();
    const canModifyBoard = hasRole('manager', 'housekeeping', 'maintenance', 'reception');
    const allowedHk = hasRole('reception')
        ? ['clean', 'dirty', 'cleaning', 'inspecting']
        : hasRole('maintenance')
            ? ['maintenance', 'out_of_service', 'dirty']
            : housekeepingStatuses;

    filtered.forEach(room => {
        const card = makeElement('article', 'admin-card');
        const heading = makeElement('h3', '', `Room ${room.roomNumber} · ${room.roomType} `);
        heading.appendChild(makeElement('span', `admin-status-badge is-${room.operationalStatus}`, room.operationalStatus.replaceAll('_', ' ').toUpperCase()));
        card.appendChild(heading);

        const stayLabel = room.occupiedByReference
            ? `Occupied (${room.occupiedByGuest ? `${room.occupiedByGuest} · ` : ''}${room.occupiedByReference})`
            : room.reservedByReference
                ? `Reserved (${room.reservedByGuest ? `${room.reservedByGuest} · ` : ''}${room.reservedByReference})`
                : 'No active stay';
        card.appendChild(makeElement('p', '', `${room.floor} · Physical status: ${room.housekeepingStatus} · Stay state: ${stayLabel}${room.openMaintenanceCount ? ` · ${room.openMaintenanceCount} open ticket(s)` : ''}`));

        if (canModifyBoard) {
            const controls = makeElement('div', 'admin-inline-form');
            const select = createSelect(allowedHk, allowedHk.includes(room.housekeepingStatus) ? room.housekeepingStatus : allowedHk[0]);
            const notesInput = document.createElement('input');
            notesInput.type = 'text';
            notesInput.maxLength = 500;
            notesInput.placeholder = 'Status change note';
            const applyBtn = makeElement('button', 'btn btn-outline', 'Update status');
            applyBtn.type = 'button';
            applyBtn.addEventListener('click', async () => {
                applyBtn.disabled = true;
                try {
                    await request(`/api/admin/operations/rooms/${room.id}/status`, {
                        method: 'PATCH',
                        body: JSON.stringify({
                            housekeepingStatus: select.value,
                            notes: notesInput.value.trim()
                        })
                    });
                    showMessage(dashboardMessage, `Room ${room.roomNumber} updated to ${select.value}.`, false);
                    await refreshOperationalPanels();
                } catch (error) {
                    showMessage(dashboardMessage, error.message, true);
                } finally {
                    applyBtn.disabled = false;
                }
            });
            controls.append(select, notesInput, applyBtn);
            card.appendChild(controls);
        }
        board.appendChild(card);
    });
}

async function loadRoomStatusHistory() {
    const list = document.getElementById('opRoomStatusHistoryList');
    if (!list) return;
    const source = document.getElementById('opRoomHistorySource')?.value || '';
    const query = source ? `?sourceModule=${encodeURIComponent(source)}` : '';
    loadedRoomStatusHistory = await request(`/api/admin/operations/room-status-history${query}`);
    if (!loadedRoomStatusHistory.length) {
        showEmpty(list, 'No room status history transitions recorded yet.');
        return;
    }
    list.replaceChildren();
    loadedRoomStatusHistory.slice(0, 40).forEach(entry => {
        const card = makeElement('article', 'admin-card');
        card.appendChild(makeElement('h3', '', `Room ${entry.roomNumber} (${entry.floor}) · ${entry.previousOperationalStatus || '—'} → ${entry.nextOperationalStatus}`));
        card.appendChild(makeElement('p', '', `${entry.createdAt} · ${entry.sourceModule} · Physical: ${entry.previousHousekeepingStatus || '—'} → ${entry.nextHousekeepingStatus} · By ${entry.changedBy || 'system'}`));
        if (entry.notes) card.appendChild(makeElement('p', '', entry.notes));
        list.appendChild(card);
    });
}

async function loadOperationsDashboard() {
    const data = await request('/api/admin/operations/dashboard');
    loadedOperationsData = data;
    const k = data.kpis || {};
    const assign = (id, value) => {
        const el = document.getElementById(id);
        if (el) el.textContent = String(value ?? 0);
    };
    assign('opTotalRooms', k.totalRooms);
    assign('opAvailableRooms', k.availableRooms);
    assign('opOccupiedRooms', k.occupiedRooms);
    assign('opReservedRooms', k.reservedRooms);
    assign('opCleaningRooms', k.cleaningRooms);
    assign('opMaintOutRooms', (k.maintenanceRooms || 0) + (k.outOfServiceRooms || 0));
    assign('opExpectedArrivals', k.expectedArrivalsToday);
    assign('opExpectedDepartures', k.expectedDeparturesToday);
    assign('opInHouseGuests', k.checkedInGuestsCount);
    assign('opPendingHkTasks', k.pendingHousekeepingTasks);
    assign('opOpenMntRequests', k.openMaintenanceRequests);

    const canDesk = hasRole('manager', 'reception');
    const arrivalsSection = document.getElementById('opArrivalsSection');
    const inHouseSection = document.getElementById('opInHouseSection');
    if (arrivalsSection) arrivalsSection.hidden = !canDesk;
    if (inHouseSection) inHouseSection.hidden = !canDesk;
    const inspForm = document.getElementById('hkInspectionForm');
    if (inspForm) inspForm.hidden = !hasRole('manager', 'housekeeping');

    if (canDesk) {
        renderOperationsArrivals();
        renderOperationsInHouse();
    }
    renderOperationsRoomBoard();
}

document.getElementById('opArrivalSearch')?.addEventListener('input', renderOperationsArrivals);
document.getElementById('opInHouseSearch')?.addEventListener('input', renderOperationsInHouse);
document.getElementById('opRoomBoardSearch')?.addEventListener('input', renderOperationsRoomBoard);
document.getElementById('opRoomBoardFloor')?.addEventListener('change', renderOperationsRoomBoard);
document.getElementById('opRoomBoardStatus')?.addEventListener('change', renderOperationsRoomBoard);
document.getElementById('opRoomHistorySource')?.addEventListener('change', () => {
    loadRoomStatusHistory().catch(err => showMessage(dashboardMessage, err.message, true));
});
document.getElementById('adminNotifQuickBtn')?.addEventListener('click', () => {
    activateTab('notifications');
});
document.getElementById('adminNotifFilterForm')?.addEventListener('submit', event => {
    event.preventDefault();
    loadAdminNotifications().catch(err => showMessage(dashboardMessage, err.message, true));
});
document.getElementById('adminNotifMarkAllBtn')?.addEventListener('click', async () => {
    const category = document.getElementById('adminNotifFilterCategory')?.value || '';
    try {
        const result = await request('/api/admin/notifications/read-all', {
            method: 'POST',
            body: JSON.stringify({ category })
        });
        updateAdminNotificationBadges(result.unreadCount);
        await loadAdminNotifications();
        showMessage(dashboardMessage, `${result.updatedCount || 0} notification(s) marked read.`, false);
    } catch (error) {
        showMessage(dashboardMessage, error.message, true);
    }
});
document.getElementById('reviewFilterForm')?.addEventListener('submit', event => {
    event.preventDefault();
    loadReviews().catch(err => showMessage(dashboardMessage, err.message, true));
});
document.getElementById('reviewFilterReset')?.addEventListener('click', () => {
    document.getElementById('reviewFilterForm')?.reset();
    loadReviews().catch(err => showMessage(dashboardMessage, err.message, true));
});

async function refreshOperationalPanels() {
    const tasks = [loadOverview(), loadAdminNotifications()];
    if (hasRole('manager', 'reception', 'housekeeping', 'maintenance')) {
        tasks.push(loadOperationsDashboard(), loadRoomStatusHistory());
    }
    if (hasRole('manager')) tasks.push(loadRooms(), loadStaff());
    if (hasRole('manager', 'accountant')) tasks.push(loadFinanceReport(), loadOtherIncome(), loadFinanceLedger(), loadExpenses(), loadAuditLogs());
    if (hasRole('manager', 'reception', 'accountant')) tasks.push(loadPayments());
    if (hasRole('manager', 'reception')) tasks.push(loadBookings(), loadAvailabilityCalendar(), loadReviews(), loadCustomers());
    if (hasRole('manager', 'reception', 'housekeeping')) tasks.push(loadRoomUnits(), loadAdvancedHousekeeping());
    if (hasRole('manager', 'maintenance', 'housekeeping', 'reception')) tasks.push(loadMaintenance());
    if (hasRole('manager', 'kitchen')) tasks.push(loadMenu(), loadOrders());
    if (hasRole('manager', 'inventory_manager', 'storekeeper', 'kitchen', 'housekeeping', 'maintenance')) {
        tasks.push(loadPhase6Panels());
    } else if (hasRole('purchasing_officer', 'accountant')) {
        tasks.push(loadPhase6Panels());
    }
    await Promise.all(tasks);
}

async function loadPhase6Panels() {
    await loadInventoryPanel();
    await loadProcurementPanel();
}

async function loadDashboard() {
    showMessage(dashboardMessage, 'Loading hotel operations…', false);
    try {
        await refreshOperationalPanels();
        showMessage(dashboardMessage, '', false);
    } catch (error) {
        showMessage(dashboardMessage, error.message, true);
    }
}

function setAuthenticated(user) {
    currentUser = user;
    adminDashboard.hidden = false;
    staffSessionInfo.textContent = `Signed in as ${currentUser.fullName} (${currentUser.role.toUpperCase()}).`;
    applyRoleVisibility();
    document.querySelectorAll('[data-menu-manager]').forEach(element => {
        element.hidden = !hasRole('manager');
    });
    loadDashboard();
}

document.getElementById('adminLogout').addEventListener('click', async () => {
    try {
        await request('/api/admin/logout', { method: 'POST', body: '{}' });
        window.location.replace('/admin/login');
    } catch (error) {
        showMessage(dashboardMessage, error.message, true);
    }
});

document.getElementById('refreshDashboard').addEventListener('click', loadDashboard);

document.querySelectorAll('[data-admin-tab]').forEach(button => {
    button.addEventListener('click', () => {
        if (!button.hidden) activateTab(button.dataset.adminTab);
    });
});

request('/api/admin/session')
    .then(result => {
        if (!result.authenticated || !result.user) {
            window.location.replace('/admin/login');
            return;
        }
        setAuthenticated(result.user);
    })
    .catch(() => window.location.replace('/admin/login'));
