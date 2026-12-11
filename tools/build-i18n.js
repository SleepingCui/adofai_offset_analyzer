const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const languages = ['zh', 'en', 'kr'];
const data = JSON.parse(fs.readFileSync(path.join(root, 'i18n.json'), 'utf8'));

for (const lang of languages) {
    if (!data[lang] || typeof data[lang] !== 'object') {
        throw new Error(`i18n.json is missing the "${lang}" object`);
    }
    for (const [key, value] of Object.entries(data[lang])) {
        if (typeof value !== 'string') {
            throw new Error(`i18n.json ${lang}.${key} must be a string`);
        }
    }
}

const baseKeys = Object.keys(data.zh);
for (const lang of languages.slice(1)) {
    const missing = baseKeys.filter((key) => !(key in data[lang]));
    const extra = Object.keys(data[lang]).filter((key) => !(key in data.zh));
    if (missing.length || extra.length) {
        throw new Error(`i18n.json key mismatch for "${lang}": missing [${missing.join(', ')}], extra [${extra.join(', ')}]`);
    }
}

const output = [
    '// Generated from i18n.json by tools/build-i18n.js. Edit i18n.json instead.',
    `const I18N_STRINGS = ${JSON.stringify(data, null, 4)};`,
    '',
].join('\n');

fs.writeFileSync(path.join(root, 'i18n.js'), output);
console.log(`i18n.js written (${languages.map((lang) => `${lang}: ${Object.keys(data[lang]).length}`).join(', ')})`);
