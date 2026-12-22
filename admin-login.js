const adminLoginForm = document.getElementById('adminLoginForm');
const loginMessage = document.getElementById('loginMessage');

function showLoginMessage(message, isError) {
    loginMessage.textContent = message;
    loginMessage.classList.toggle('is-error', Boolean(isError));
    loginMessage.classList.toggle('is-success', Boolean(message) && !isError);
}

adminLoginForm.addEventListener('submit', async event => {
    event.preventDefault();
    const values = new FormData(adminLoginForm);
    showLoginMessage('Signing in…', false);

    try {
        const response = await fetch('/api/admin/login', {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                username: values.get('username').trim(),
                password: values.get('password')
            })
        });
        const result = await response.json().catch(() => ({}));
        if (!response.ok) {
            throw new Error(result.error || `Sign in failed (${response.status}).`);
        }

        adminLoginForm.reset();
        window.location.replace('/admin');
    } catch (error) {
        const submitBtn = document.getElementById('adminLoginSubmitBtn');
        if (submitBtn) {
            submitBtn.disabled = false;
            submitBtn.textContent = 'Sign in';
        }
        showLoginMessage(error.message, true);
    }
});

const toggleAdminPassword = document.getElementById('toggleAdminPassword');
const adminPasswordInput = document.getElementById('adminPassword');
if (toggleAdminPassword && adminPasswordInput) {
    toggleAdminPassword.addEventListener('click', () => {
        const nextVisible = adminPasswordInput.type === 'password';
        adminPasswordInput.type = nextVisible ? 'text' : 'password';
        toggleAdminPassword.textContent = nextVisible ? 'Hide' : 'Show';
        toggleAdminPassword.setAttribute('aria-pressed', String(nextVisible));
        toggleAdminPassword.setAttribute('aria-label', nextVisible ? 'Hide password' : 'Show password');
    });
}
if (adminLoginForm) {
    adminLoginForm.addEventListener('submit', () => {
        const submitBtn = document.getElementById('adminLoginSubmitBtn');
        if (submitBtn && adminLoginForm.checkValidity()) {
            submitBtn.disabled = true;
            submitBtn.textContent = 'Signing in…';
        }
    });
}
