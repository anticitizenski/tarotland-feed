'use strict';
// Продлевает токены Instagram ещё на 60 дней (Meta разрешает, если токену больше суток и он ещё жив).
// Запускать раз в неделю-две. Сами токены на экран не выводятся.
//   node poster/refresh-tokens.js          новые токены записываются в poster/.env
//   node poster/refresh-tokens.js --gh     новые токены записываются в секреты GitHub (нужен gh и право менять секреты)
const fs = require('fs'), path = require('path'), { spawnSync } = require('child_process');
const envFile = path.join(__dirname, '.env');
const lines = fs.existsSync(envFile) ? fs.readFileSync(envFile, 'utf8').split(/\r?\n/) : [];
const get = (k) => process.env[k] || (lines.find((l) => l.startsWith(k + '=')) || '').slice(k.length + 1).trim();
const GH = process.argv.includes('--gh');

(async () => {
  let bad = 0;
  for (const lang of ['TR', 'EN', 'RU']) {
    const key = 'IG_TOKEN_' + lang, old = get(key);
    if (!old) { console.log(key + ': нет, пропущен'); continue; }
    if (/^EA/.test(old)) { console.log(key + ': токен Facebook (EAA), продлевать не нужно или нельзя этим способом, пропущен'); continue; }
    const u = 'https://graph.instagram.com/refresh_access_token?grant_type=ig_refresh_token&access_token=' + encodeURIComponent(old);
    const j = await fetch(u).then((r) => r.json()).catch((e) => ({ error: { message: e.message } }));
    if (!j.access_token) { console.log(key + ': не продлён: ' + ((j.error && j.error.message) || 'нет ответа')); bad++; continue; }
    if (GH) {
      const r = spawnSync('gh', ['secret', 'set', key], { input: j.access_token, encoding: 'utf8' });
      if (r.status !== 0) { console.log(key + ': продлён, но в GitHub не записан: ' + (r.stderr || '').trim()); bad++; continue; }
    } else {
      const i = lines.findIndex((l) => l.startsWith(key + '='));
      if (i >= 0) lines[i] = key + '=' + j.access_token; else lines.push(key + '=' + j.access_token);
      fs.writeFileSync(envFile, lines.join('\n').replace(/\n*$/, '\n'));
    }
    console.log(key + ': продлён на ' + Math.round(j.expires_in / 86400) + ' дн.');
  }
  if (bad) process.exitCode = 1;
})();
