const adminLoginForm = document.getElementById('adminLoginForm');
const adminDashboard = document.getElementById('adminDashboard');
const loginMessage = document.getElementById('loginMessage');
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
const housekeepingStatuses = ['clean', 'dirty', 'inspecting', 'maintenance'];
const staffRoles = ['manager', 'reception', 'kitchen', 'housekeeping', 'maintenance'];

let currentUser = null;
let loadedRooms = [];
let loadedRoomUnits = [];
let loadedMenuItems = [];
let loadedHousekeepingTasks = [];
let loadedHousekeepingStaff = [];
let loadedHousekeepingLogs = [];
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

function showMessage(target, message, isError) {
    target.textContent = message;
    target.classList.toggle('is-error', Boolean(isError));
    target.classList.toggle('is-success', Boolean(message) && !isError);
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
    const activeTab = tabs.find(tab => tab.classList.contains('is-active') && !tab.hidden);
    if (activeTab) {
        activateTab(activeTab.dataset.adminTab);
    } else if (firstVisibleTab) {
        activateTab(firstVisibleTab);
    }
}

const roomTypeSelect = document.getElementById('adminRoomType');
const roomUnitTypeSelect = document.getElementById('roomUnitType');
const walkinRoomTypeSelect = document.getElementById('walkinRoomType');
populateRoomTypeSelect(roomTypeSelect);
populateRoomTypeSelect(roomUnitTypeSelect);
populateRoomTypeSelect(walkinRoomTypeSelect);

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
    const walkinIn = document.getElementById('walkinCheckIn');
    const walkinOut = document.getElementById('walkinCheckOut');
    if (walkinIn && !walkinIn.value) walkinIn.value = today;
    if (walkinOut && !walkinOut.value) walkinOut.value = tomorrow;
    const paidAt = document.getElementById('paymentPaidAt');
    if (paidAt && !paidAt.value) paidAt.value = today;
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
    document.getElementById('summaryHousekeeping').textContent = `${overview.dirtyRooms} / ${overview.maintenanceRooms}`;
    document.getElementById('summaryCheckInsOuts').textContent = `${overview.todaysCheckIns} / ${overview.todaysCheckOuts}`;
    document.getElementById('summaryOrdersReviews').textContent = `${overview.activeOrders} / ${overview.pendingReviews}`;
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

async function loadBookings() {
    const [bookings, cancellationRequests] = await Promise.all([
        request('/api/admin/bookings'),
        request('/api/admin/cancellation-requests')
    ]);
    const list = document.getElementById('bookingList');
    if (!bookings.length) {
        showEmpty(list, 'No room bookings have been received yet.');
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
        ? ['clean', 'dirty', 'inspecting']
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

async function loadAdvancedHousekeeping() {
    const [staff, tasks, logs] = await Promise.all([
        request('/api/admin/housekeeping/staff'),
        request('/api/admin/housekeeping/tasks'),
        request('/api/admin/housekeeping/logs')
    ]);
    loadedHousekeepingStaff = staff;
    loadedHousekeepingTasks = tasks;
    loadedHousekeepingLogs = logs;
    populateHousekeepingTaskFormOptions();
    renderHousekeepingTasks();
    renderHousekeepingLogs();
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
    const items = await request('/api/admin/menu');
    loadedMenuItems = items;
    const list = document.getElementById('menuList');
    const editSelect = document.getElementById('menuItemId');
    const selectedId = editSelect.value;
    editSelect.replaceChildren();
    const newOption = document.createElement('option');
    newOption.value = '';
    newOption.textContent = 'Add a new item';
    editSelect.appendChild(newOption);
    items.forEach(item => {
        const option = document.createElement('option');
        option.value = String(item.id);
        option.textContent = `${item.name} (${item.type})`;
        editSelect.appendChild(option);
    });
    editSelect.value = items.some(item => String(item.id) === selectedId) ? selectedId : '';
    if (!items.length) return showEmpty(list, 'No menu items have been added yet.');
    list.replaceChildren();
    items.forEach(item => {
        const card = makeElement('article', 'admin-card');
        card.appendChild(makeElement('h3', '', `${item.name} · ${formatEtb(item.price)}`));
        card.appendChild(makeElement('p', '', `${item.type === 'food' ? 'Food' : 'Drink'} · ${item.category} · ${item.active ? 'Listed' : 'Hidden'}`));
        card.appendChild(makeElement('p', '', item.description));
        const actions = makeElement('div', 'admin-card-actions');
        const edit = makeElement('button', 'btn btn-outline', 'Edit details');
        edit.type = 'button';
        edit.addEventListener('click', () => {
            editSelect.value = String(item.id);
            editSelect.dispatchEvent(new Event('change'));
            document.getElementById('menuFormTitle').scrollIntoView({ behavior: 'smooth', block: 'center' });
        });
        const toggle = makeElement('button', 'btn btn-outline', item.active ? 'Hide from menu' : 'Show on menu');
        toggle.type = 'button';
        toggle.addEventListener('click', async () => {
            toggle.disabled = true;
            try {
                await request(`/api/admin/menu/${item.id}`, {
                    method: 'PATCH',
                    body: JSON.stringify({ active: !item.active })
                });
                await loadMenu();
            } catch (error) {
                showMessage(dashboardMessage, error.message, true);
            }
        });
        actions.append(edit, toggle);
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
        return;
    }
    form.elements.type.value = item.type;
    form.elements.name.value = item.name;
    form.elements.category.value = item.category;
    form.elements.price.value = item.price;
    form.elements.image.value = item.image;
    form.elements.description.value = item.description;
});

document.getElementById('menuForm').addEventListener('submit', async event => {
    event.preventDefault();
    const form = event.currentTarget;
    const values = new FormData(form);
    const message = document.getElementById('menuMessage');
    try {
        const id = values.get('menuItemId');
        await request(id ? `/api/admin/menu/${id}` : '/api/admin/menu', {
            method: id ? 'PUT' : 'POST',
            body: JSON.stringify({
                type: values.get('type'),
                name: values.get('name').trim(),
                description: values.get('description').trim(),
                category: values.get('category'),
                price: Number(values.get('price')),
                image: values.get('image').trim(),
                active: id ? loadedMenuItems.find(item => String(item.id) === id).active : true
            })
        });
        form.reset();
        showMessage(message, id ? 'Menu item updated.' : 'Menu item added.', false);
        await loadMenu();
    } catch (error) {
        showMessage(message, error.message, true);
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
        const items = order.items.map(item => `${item.quantity} × ${item.name} (${formatEtb(item.unitPrice)})`).join(' · ');
        card.appendChild(makeElement('p', '', items));
        card.appendChild(makeElement('p', '', `Total ${formatEtb(order.totalPrice)} · ${order.createdAt}`));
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

async function loadReviews() {
    const reviews = await request('/api/admin/reviews');
    const list = document.getElementById('reviewList');
    if (!reviews.length) return showEmpty(list, 'No guest reviews have been submitted.');
    list.replaceChildren();
    reviews.forEach(review => {
        const card = makeElement('article', 'admin-card');
        card.appendChild(makeElement('h3', '', `${review.guestName} · ${review.rating}/5`));
        card.appendChild(makeElement('p', '', review.reviewText));
        card.appendChild(makeElement('p', '', `${review.createdAt} · ${review.status}`));
        const actions = makeElement('div', 'admin-card-actions');
        const status = createSelect(['pending', 'published', 'rejected'], review.status);
        const save = makeElement('button', 'btn btn-primary', 'Save moderation');
        save.type = 'button';
        save.addEventListener('click', async () => {
            save.disabled = true;
            try {
                await request(`/api/admin/reviews/${review.id}`, {
                    method: 'PATCH',
                    body: JSON.stringify({ status: status.value })
                });
                showMessage(dashboardMessage, 'Review moderation updated.', false);
                await Promise.all([loadReviews(), loadOverview()]);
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
                : `Order ${entry.orderNumber} (${entry.orderGuest || ''})`;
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

document.getElementById('paymentForm').addEventListener('submit', async event => {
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
                notes: values.get('notes').trim()
            })
        });
        form.reset();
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
    const report = await request(`/api/admin/reports/finance?${query}`);
    document.getElementById('finRoomCollected').textContent = formatEtb(report.roomCollected);
    document.getElementById('finRestaurantCollected').textContent = formatEtb(report.restaurantCollected);
    document.getElementById('finExpenses').textContent = formatEtb(report.totalExpenses);
    document.getElementById('finNetProfit').textContent = formatEtb(report.netProfit);
    document.getElementById('finRefunds').textContent = formatEtb(report.refundsTotal);
    document.getElementById('finOutstanding').textContent = formatEtb(report.outstandingBalance);
    document.getElementById('finBookedValue').textContent = formatEtb(report.bookedRoomValue);
    document.getElementById('finOccupancy').textContent = `${report.occupancyRatePercent}% (${report.occupiedUnitsToday}/${report.totalBookableUnits})`;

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
}

async function loadExpenses() {
    const expenses = await request('/api/admin/expenses');
    const list = document.getElementById('expenseList');
    if (!expenses.length) return showEmpty(list, 'No hotel expenses have been recorded yet.');
    list.replaceChildren();
    expenses.forEach(expense => {
        const card = makeElement('article', 'admin-card');
        card.appendChild(makeElement('h3', '', `${expense.title} · ${formatEtb(expense.amount)}`));
        card.appendChild(makeElement('p', '', `${expense.category} · ${expense.expenseDate} · By ${expense.recordedBy || 'manager'}`));
        if (expense.notes) card.appendChild(makeElement('p', '', expense.notes));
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
        list.appendChild(card);
    });
}

async function loadAuditLogs() {
    const logs = await request('/api/admin/audit-logs');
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
        await loadFinanceReport();
    } catch (error) {
        showMessage(dashboardMessage, error.message, true);
    }
});

document.getElementById('expenseForm').addEventListener('submit', async event => {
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
                notes: values.get('notes').trim()
            })
        });
        form.reset();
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

async function refreshOperationalPanels() {
    const tasks = [loadOverview()];
    if (hasRole('manager')) tasks.push(loadRooms(), loadStaff(), loadFinanceReport(), loadExpenses(), loadAuditLogs());
    if (hasRole('manager', 'reception')) tasks.push(loadBookings(), loadPayments(), loadReviews());
    if (hasRole('manager', 'reception', 'housekeeping')) tasks.push(loadRoomUnits(), loadAdvancedHousekeeping());
    if (hasRole('manager', 'maintenance', 'housekeeping', 'reception')) tasks.push(loadMaintenance());
    if (hasRole('manager', 'kitchen')) tasks.push(loadMenu(), loadOrders());
    await Promise.all(tasks);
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

function setAuthenticated(authenticated, user) {
    currentUser = authenticated && user ? user : null;
    adminLoginForm.hidden = authenticated;
    adminDashboard.hidden = !authenticated;
    if (currentUser) {
        staffSessionInfo.textContent = `Signed in as ${currentUser.fullName} (${currentUser.role.toUpperCase()}).`;
        applyRoleVisibility();
        loadDashboard();
    } else {
        staffSessionInfo.textContent = 'Signed in to Aderavanta Grand Hotel operations.';
    }
}

adminLoginForm.addEventListener('submit', async event => {
    event.preventDefault();
    const values = new FormData(adminLoginForm);
    showMessage(loginMessage, 'Signing in…', false);
    try {
        const result = await request('/api/admin/login', {
            method: 'POST',
            body: JSON.stringify({
                username: values.get('username').trim(),
                password: values.get('password')
            })
        });
        adminLoginForm.reset();
        showMessage(loginMessage, '', false);
        setAuthenticated(true, result.user);
    } catch (error) {
        showMessage(loginMessage, error.message, true);
    }
});

document.getElementById('adminLogout').addEventListener('click', async () => {
    try {
        await request('/api/admin/logout', { method: 'POST', body: '{}' });
    } catch (error) {
        showMessage(dashboardMessage, error.message, true);
    }
    setAuthenticated(false, null);
});

document.getElementById('refreshDashboard').addEventListener('click', loadDashboard);

document.querySelectorAll('[data-admin-tab]').forEach(button => {
    button.addEventListener('click', () => {
        if (!button.hidden) activateTab(button.dataset.adminTab);
    });
});

request('/api/admin/session')
    .then(result => setAuthenticated(result.authenticated, result.user))
    .catch(error => showMessage(loginMessage, error.message, true));
