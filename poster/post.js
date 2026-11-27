'use strict';
// Автопостер Tarotland: выкладывает в Instagram посты, у которых подошло время по poster/schedule.json.
// Официальный способ Meta: одиночная картинка или карусель до 20 слайдов. Токен Instagram (начинается с IG) идёт на graph.instagram.com,
// токен Facebook / Unified login (начинается с EAA) на graph.facebook.com; запросы одинаковые.
// Запускать по расписанию, например раз в 15 минут (GitHub Actions или Планировщик заданий Windows).
//   node poster/post.js            выложить всё, у чего подошло время
//   node poster/post.js --dry      показать, что выложилось бы, ничего не отправляя
//   node poster/post.js --check    проверить доступы: какой аккаунт за каким языком, сколько постов осталось в суточном лимите
// Доступы берутся из переменных окружения или из poster/.env (в git не попадает):
//   IG_TOKEN_TR, IG_TOKEN_EN, IG_TOKEN_RU   токены аккаунтов (IG-токены живут 60 дней, их продлевает refresh-tokens.js)
//   IG_ID_TR, IG_ID_EN, IG_ID_RU           номер аккаунта Instagram, если постер не найдёт его сам (нужен только для EAA-токенов)
// Картинки Meta забирает по открытой ссылке: config.json, поле imageBase (адрес, где лежит папка posts/).
// Выложенное записывается в poster/posted.json: язык -> пост -> время, ссылка. Повторно пост не выкладывается.
const fs = require('fs'), path = require('path');
const HERE = path.resolve(__dirname, '..');
const HOST = (tok) => (/^EA/.test(tok) ? 'https://graph.facebook.com/v27.0' : 'https://graph.instagram.com/v27.0');
const CFG = JSON.parse(fs.readFileSync(path.join(__dirname, 'config.json'), 'utf8'));
const DRY = process.argv.includes('--dry'), CHECK = process.argv.includes('--check');
const POSTED = path.join(__dirname, 'posted.json');

// poster/.env: строки KEY=value; переменные окружения важнее
const envFile = path.join(__dirname, '.env');
if (fs.existsSync(envFile)) for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
  const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/); if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
}
const token = (lang) => process.env['IG_TOKEN_' + lang.toUpperCase()] || '';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function ig(method, url, params, tok) {
  const u = new URL(url.startsWith('http') ? url : HOST(tok) + url);
  let body;
  if (method === 'GET') { for (const [k, v] of Object.entries(params || {})) u.searchParams.set(k, v); u.searchParams.set('access_token', tok); }
  else body = new URLSearchParams(Object.assign({}, params, { access_token: tok }));
  const r = await fetch(u, { method, body });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.error) { const e = new Error((j.error && (j.error.error_user_msg || j.error.message)) || ('HTTP ' + r.status)); e.code = j.error && j.error.code; throw e; }
  return j;
}
// контейнер готов к публикации: картинку Meta скачивает сама, обычно за секунды
async function ready(id, tok) {
  for (let i = 0; i < 18; i++) {
    const s = (await ig('GET', '/' + id, { fields: 'status_code' }, tok)).status_code;
    if (s === 'FINISHED' || s === 'PUBLISHED') return;
    if (s === 'ERROR' || s === 'EXPIRED') throw new Error('контейнер ' + id + ': ' + s);
    await sleep(10000);
  }
  throw new Error('контейнер ' + id + ' не готов за 3 минуты');
}
async function publish(item, me, tok) {
  const urls = item.images.map((f) => CFG.imageBase.replace(/\/$/, '') + '/' + f);
  const caption = fs.readFileSync(path.join(HERE, item.caption), 'utf8').trim();
  let creation;
  if (urls.length === 1) {
    creation = (await ig('POST', '/' + me + '/media', { image_url: urls[0], caption }, tok)).id;
  } else {
    const kids = [];
    for (const u of urls) kids.push((await ig('POST', '/' + me + '/media', { image_url: u, is_carousel_item: 'true' }, tok)).id);
    for (const k of kids) await ready(k, tok);
    creation = (await ig('POST', '/' + me + '/media', { media_type: 'CAROUSEL', children: kids.join(','), caption }, tok)).id;
  }
  await ready(creation, tok);
  const media = (await ig('POST', '/' + me + '/media_publish', { creation_id: creation }, tok)).id;
  const link = await ig('GET', '/' + media, { fields: 'permalink' }, tok).then((j) => j.permalink).catch(() => '');
  return { media, link };
}

// какой аккаунт Instagram стоит за токеном
async function account(lang, tok) {
  const fixed = process.env['IG_ID_' + lang.toUpperCase()] || (CFG.accounts[lang] && CFG.accounts[lang].igId); // номер аккаунта не секрет: он виден в кабинете Meta
  if (!/^EA/.test(tok)) { const me = await ig('GET', '/me', { fields: 'user_id,username' }, tok); return { id: fixed || me.user_id || me.id, name: me.username }; }
  if (fixed) { const a = await ig('GET', '/' + fixed, { fields: 'username' }, tok); return { id: fixed, name: a.username }; }
  const pages = (await ig('GET', '/me/accounts', { fields: 'instagram_business_account{id,username}' }, tok)).data || [];
  const found = pages.map((p) => p.instagram_business_account).filter(Boolean);
  if (found.length === 1) return { id: found[0].id, name: found[0].username };
  throw new Error(found.length ? 'к токену привязано несколько аккаунтов (' + found.map((a) => '@' + a.username + ' ' + a.id).join(', ') + '): задай IG_ID_' + lang.toUpperCase() : 'не нашёл аккаунт Instagram: задай IG_ID_' + lang.toUpperCase());
}

(async () => {
  const posted = fs.existsSync(POSTED) ? JSON.parse(fs.readFileSync(POSTED, 'utf8')) : {};
  const langs = Object.keys(CFG.accounts), who = {};
  for (const lang of langs) {
    const tok = token(lang);
    if (!tok) { console.log(lang + ': нет токена IG_TOKEN_' + lang.toUpperCase() + ', язык пропущен'); continue; }
    try { who[lang] = Object.assign({ tok }, await account(lang, tok)); }
    catch (e) { console.log(lang + ': токен не принят: ' + e.message); }
  }
  if (CHECK) {
    for (const [lang, a] of Object.entries(who)) {
      const lim = await ig('GET', '/' + a.id + '/content_publishing_limit', { fields: 'quota_usage,config' }, a.tok).then((j) => j.data && j.data[0]).catch(() => null);
      console.log(lang + ': @' + a.name + (lim ? ', выложено за сутки ' + lim.quota_usage + ' из ' + (lim.config && lim.config.quota_total) : ''));
    }
    if (!CFG.imageBase) console.log('в config.json не задан imageBase: Meta не сможет забрать картинки');
    return;
  }
  if (!CFG.imageBase && !DRY) throw new Error('в poster/config.json не задан imageBase (открытый адрес папки с posts/)');
  const sched = JSON.parse(fs.readFileSync(path.join(__dirname, 'schedule.json'), 'utf8')).items, now = Date.now();
  const due = sched.filter((x) => Date.parse(x.when) <= now && !(posted[x.lang] && posted[x.lang][x.id]) && (DRY || who[x.lang]));
  if (!due.length) { console.log('сейчас выкладывать нечего'); return; }
  let changed = false;
  for (const item of due) {
    const late = Math.round((now - Date.parse(item.when)) / 60000);
    if (late > CFG.maxLateMinutes) { console.log(item.lang + ' ' + item.id + ': опоздание ' + late + ' мин, пропущен (пересобери расписание, он встанет в новый день)'); continue; }
    if (DRY) { console.log('[проба] ' + item.lang + ' ' + item.id + ' (' + item.images.length + ' слайд.) ' + item.local); continue; }
    try {
      const r = await publish(item, who[item.lang].id, who[item.lang].tok);
      (posted[item.lang] = posted[item.lang] || {})[item.id] = { at: new Date().toISOString(), media: r.media, link: r.link };
      changed = true;
      fs.writeFileSync(POSTED, JSON.stringify(posted, null, 1));
      console.log(item.lang + ' ' + item.id + ': выложен ' + r.link);
    } catch (e) { console.log(item.lang + ' ' + item.id + ': ошибка: ' + e.message); process.exitCode = 1; }
  }
  if (!changed) return;
})().catch((e) => { console.error(e.message); process.exit(1); });
