const fs = require('node:fs');
const path = require('node:path');
const { DEMO_MENU_ITEMS } = require('./demo-menu-catalog');

const HTML_ENTRYPOINTS = [
    'index.html',
    'account.html',
    'reviews.html',
    'admin.html',
    'admin-login.html'
];

const ROUTE_FILE_MAP = {
    'admin/login.js': 'admin-login.js'
};

const PLACEHOLDER_RE = /(?:replace-with|your-hotel-domain\.example|changeme)/i;

/**
 * Inspect local and remote menu assets referenced by the verified menu catalog.
 */
function checkMenuAssets(rootDir, environment = process.env) {
    const localFiles = [];
    const missingFiles = [];
    const externalUrls = [];
    const seenLocal = new Set();
    const configuredDir = typeof environment.MENU_IMAGES_DIR === 'string'
        ? environment.MENU_IMAGES_DIR.trim()
        : '';
    const menuDir = configuredDir ? path.resolve(configuredDir) : path.join(rootDir, 'uploads', 'menu');

    for (const item of DEMO_MENU_ITEMS) {
        const img = String(item.image || '').trim();
        if (!img) {
            missingFiles.push({ name: item.name, image: '(empty)' });
            continue;
        }
        if (img.startsWith('/menu-images/')) {
            const filename = img.slice('/menu-images/'.length);
            if (!seenLocal.has(filename)) {
                seenLocal.add(filename);
                const fullPath = path.join(menuDir, filename);
                if (!fs.existsSync(fullPath)) {
                    missingFiles.push({ name: item.name, image: img });
                } else {
                    const stats = fs.statSync(fullPath);
                    if (!stats.isFile() || stats.size <= 0) {
                        missingFiles.push({ name: item.name, image: img });
                    } else {
                        localFiles.push({ name: item.name, filename, bytes: stats.size });
                    }
                }
            }
        } else {
            externalUrls.push({ name: item.name, image: img });
        }
    }

    return {
        menuImagesDir: menuDir,
        totalMenuItems: DEMO_MENU_ITEMS.length,
        localMenuImages: localFiles.length,
        externalMenuImages: externalUrls.length,
        localFiles,
        missingFiles
    };
}

/**
 * Verify all HTML entrypoints stay CSP-compliant and reference existing local assets.
 */
function checkHtmlAndAssets(rootDir) {
    const inlineScripts = [];
    const inlineStyles = [];
    const missingRefs = [];

    for (const file of HTML_ENTRYPOINTS) {
        const fullPath = path.join(rootDir, file);
        if (!fs.existsSync(fullPath)) {
            missingRefs.push({ html: file, ref: file });
            continue;
        }
        const html = fs.readFileSync(fullPath, 'utf8');

        const scriptBlockMatches = html.match(/<script\b(?![^>]*\bsrc=)[^>]*>[\s\S]*?<\/script>/gi) || [];
        if (scriptBlockMatches.length > 0) {
            inlineScripts.push({ html: file, count: scriptBlockMatches.length });
        }

        const styleTagMatches = html.match(/<style\b[^>]*>[\s\S]*?<\/style>/gi) || [];
        const styleAttrMatches = html.match(/\sstyle\s*=\s*(?:"[^"]*"|'[^']*')/gi) || [];
        if (styleTagMatches.length + styleAttrMatches.length > 0) {
            inlineStyles.push({ html: file, count: styleTagMatches.length + styleAttrMatches.length });
        }

        const attrMatches = [...html.matchAll(/<(?:script[^>]+src|link[^>]+rel=["']stylesheet["'][^>]+href)=["']([^"']+)["']/gi)];
        for (const match of attrMatches) {
            const rawRef = match[1].trim();
            if (!rawRef || /^https?:\/\//i.test(rawRef) || rawRef.startsWith('//')) continue;
            const cleanRef = rawRef.split('?')[0].split('#')[0].replace(/^\/+/, '');
            const diskRef = ROUTE_FILE_MAP[cleanRef] || cleanRef;
            const targetPath = path.join(rootDir, diskRef);
            if (!fs.existsSync(targetPath)) {
                missingRefs.push({ html: file, ref: rawRef });
            }
        }
    }

    return { checkedHtmlFiles: HTML_ENTRYPOINTS.length, inlineScripts, inlineStyles, missingRefs };
}

/**
 * Verify .gitignore excludes secrets and report asset patterns requiring out-of-band sync.
 */
function checkGitignoreHygiene(rootDir) {
    const gitignorePath = path.join(rootDir, '.gitignore');
    if (!fs.existsSync(gitignorePath)) {
        return { ok: false, missingSecretIgnores: ['.gitignore missing'], gitIgnoredAssetDirs: [] };
    }
    const lines = fs.readFileSync(gitignorePath, 'utf8')
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line && !line.startsWith('#'));

    const requiredIgnores = ['.env', '.env.local', '.env.production'];
    const missingSecretIgnores = requiredIgnores.filter((entry) => !lines.includes(entry));
    const gitIgnoredAssetDirs = lines.includes('uploads/menu/') ? ['uploads/menu/'] : [];

    return {
        ok: missingSecretIgnores.length === 0,
        missingSecretIgnores,
        gitIgnoredAssetDirs
    };
}

/**
 * Validate production environment variables when strictProduction is enabled.
 */
function checkProductionEnv(env = process.env) {
    const errors = [];
    const checkRequired = (key) => {
        const value = env[key];
        if (typeof value !== 'string' || !value.trim() || PLACEHOLDER_RE.test(value)) {
            errors.push(`${key} is missing or uses a template placeholder`);
        }
        return String(value || '').trim();
    };

    if (env.NODE_ENV !== 'production') {
        errors.push(`NODE_ENV must be "production" (found "${env.NODE_ENV || ''}")`);
    }
    checkRequired('DB_HOST');
    checkRequired('DB_USER');
    checkRequired('DB_PASSWORD');
    if (env.DB_NAME !== 'hotel_reservation') {
        errors.push(`DB_NAME must be "hotel_reservation" for production (found "${env.DB_NAME || ''}")`);
    }
    if (String(env.DB_SSL || '').toLowerCase() !== 'true') {
        errors.push('DB_SSL must be "true" in production');
    }
    if (typeof env.DB_SSL_CA === 'string' && PLACEHOLDER_RE.test(env.DB_SSL_CA)) {
        errors.push('DB_SSL_CA uses a template placeholder');
    }
    if (typeof env.DB_SSL_CA_PATH === 'string' && env.DB_SSL_CA_PATH.trim() &&
        !fs.existsSync(path.resolve(env.DB_SSL_CA_PATH.trim()))) {
        errors.push(`DB_SSL_CA_PATH file does not exist: ${env.DB_SSL_CA_PATH.trim()}`);
    }
    if (String(env.TRUST_PROXY || '').toLowerCase() !== 'true') {
        errors.push('TRUST_PROXY must be "true" behind TLS proxy');
    }
    for (const demoFlag of ['DEMO_DATA_MODE', 'ALLOW_DEMO_MENU_SEED', 'ALLOW_DEMO_ROOM_SEED']) {
        if (String(env[demoFlag] || '').toLowerCase() === 'true') {
            errors.push(`${demoFlag} must be disabled ("false") in production`);
        }
    }
    checkRequired('ADMIN_USERNAME');
    const adminPassword = checkRequired('ADMIN_PASSWORD');
    if (adminPassword && (adminPassword.length < 16 || adminPassword.length > 256)) {
        errors.push('ADMIN_PASSWORD must be 16-256 characters');
    }
    const baseUrl = checkRequired('APP_BASE_URL');
    if (baseUrl && !baseUrl.startsWith('https://')) {
        errors.push('APP_BASE_URL must use https:// in production');
    }
    checkRequired('CHAPA_SECRET_KEY');
    checkRequired('CHAPA_WEBHOOK_SECRET');

    return { ok: errors.length === 0, errors };
}

/**
 * Run deployment readiness preflight checks without touching databases or network services.
 */
function runPreflight({
    rootDir = path.resolve(__dirname, '..'),
    env = process.env,
    strictProduction = false
} = {}) {
    const menuAssets = checkMenuAssets(rootDir, env);
    const htmlAssets = checkHtmlAndAssets(rootDir);
    const gitignore = checkGitignoreHygiene(rootDir);
    const warnings = [];

    if (gitignore.gitIgnoredAssetDirs.length > 0) {
        warnings.push(
            `Git-ignored asset directory detected (${gitignore.gitIgnoredAssetDirs.join(', ')}): ` +
            'sync uploads/menu/*.jpg explicitly during deployment so local menu images do not 404.'
        );
    }

    const failures = [];
    if (menuAssets.missingFiles.length > 0) {
        failures.push(`Missing menu images: ${JSON.stringify(menuAssets.missingFiles)}`);
    }
    if (htmlAssets.inlineScripts.length > 0) {
        failures.push(`CSP inline script blocks found: ${JSON.stringify(htmlAssets.inlineScripts)}`);
    }
    if (htmlAssets.inlineStyles.length > 0) {
        failures.push(`CSP inline style blocks/attributes found: ${JSON.stringify(htmlAssets.inlineStyles)}`);
    }
    if (htmlAssets.missingRefs.length > 0) {
        failures.push(`Missing local HTML script/CSS references: ${JSON.stringify(htmlAssets.missingRefs)}`);
    }
    if (!gitignore.ok) {
        failures.push(`Missing .gitignore secret rules: ${gitignore.missingSecretIgnores.join(', ')}`);
    }

    let prodEnv = null;
    if (strictProduction) {
        prodEnv = checkProductionEnv(env);
        if (!prodEnv.ok) {
            failures.push(...prodEnv.errors);
        }
    }

    return {
        ok: failures.length === 0,
        mode: strictProduction ? 'strict-production' : 'repository-assets',
        menuAssets,
        htmlAssets,
        gitignore,
        prodEnv,
        warnings,
        failures
    };
}

if (require.main === module) {
    const strictProduction = process.argv.includes('--strict-prod');
    const result = runPreflight({ strictProduction });
    console.log(JSON.stringify(result, null, 2));
    if (!result.ok) {
        process.exitCode = 1;
    }
}

module.exports = {
    HTML_ENTRYPOINTS,
    checkMenuAssets,
    checkHtmlAndAssets,
    checkGitignoreHygiene,
    checkProductionEnv,
    runPreflight
};
