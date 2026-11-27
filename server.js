require('dotenv').config();
const crypto = require('crypto');
const path = require('path');
const express = require('express');
const session = require('express-session');
const PgStore = require('connect-pg-simple')(session);
const { pool, init } = require('./db');

const {
  DISCORD_CLIENT_ID, DISCORD_CLIENT_SECRET, SESSION_SECRET,
  BASE_URL = 'http://localhost:3000',
  PORT = 3000,
  SHOP_NAME = 'PUMP STORE',
  ADMIN_DISCORD_IDS = '',
} = process.env;

for (const k of ['DATABASE_URL', 'SESSION_SECRET', 'DISCORD_CLIENT_ID', 'DISCORD_CLIENT_SECRET']) {
  if (!process.env[k]) { console.error(`ขาดค่า ${k} ใน .env / Environment`); process.exit(1); }
}

const admins = ADMIN_DISCORD_IDS.split(',').map(s => s.trim()).filter(Boolean);
const REDIRECT_URI = `${BASE_URL}/auth/callback`;

const app = express();
app.set('trust proxy', 1);
app.use(express.json());
app.use(session({
  store: new PgStore({ pool, createTableIfMissing: true }),
  secret: SESSION_SECRET,
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    sameSite: 'lax',
    secure: BASE_URL.startsWith('https'),
    maxAge: 30 * 24 * 60 * 60 * 1000,
  },
}));

app.get('/auth/login', (req, res) => {
  const state = crypto.randomBytes(16).toString('hex');
  req.session.oauthState = state;
  const q = new URLSearchParams({
    client_id: DISCORD_CLIENT_ID,
    redirect_uri: REDIRECT_URI,
    response_type: 'code',
    scope: 'identify',
    state,
  });
  req.session.save(() => res.redirect(`https://discord.com/oauth2/authorize?${q}`));
});

app.get('/auth/callback', async (req, res) => {
  try {
    const { code, state } = req.query;
    if (!code || !state || state !== req.session.oauthState) return res.redirect('/?error=1');

    const tokenRes = await fetch('https://discord.com/api/oauth2/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: DISCORD_CLIENT_ID,
        client_secret: DISCORD_CLIENT_SECRET,
        grant_type: 'authorization_code',
        code,
        redirect_uri: REDIRECT_URI,
      }),
    });
    if (!tokenRes.ok) throw new Error('token');
    const { access_token } = await tokenRes.json();

    const userRes = await fetch('https://discord.com/api/users/@me', {
      headers: { Authorization: `Bearer ${access_token}` },
    });
    if (!userRes.ok) throw new Error('user');
    const u = await userRes.json();

    const avatar = u.avatar ? `https://cdn.discordapp.com/avatars/${u.id}/${u.avatar}.png?size=128` : null;
    const { rows } = await pool.query(
      `INSERT INTO users (discord_id, username, avatar) VALUES ($1, $2, $3)
       ON CONFLICT (discord_id) DO UPDATE SET username = EXCLUDED.username, avatar = EXCLUDED.avatar
       RETURNING id`,
      [u.id, u.global_name || u.username, avatar]
    );

    req.session.regenerate(err => {
      if (err) return res.redirect('/?error=1');
      req.session.userId = rows[0].id;
      req.session.save(() => res.redirect('/'));
    });
  } catch (e) {
    console.error('login error:', e.message);
    res.redirect('/?error=1');
  }
});

app.post('/auth/logout', (req, res) => {
  req.session.destroy(() => res.json({ ok: true }));
});

app.get('/api/me', async (req, res) => {
  let user = null;
  if (req.session.userId) {
    const { rows } = await pool.query(
      'SELECT id, discord_id, username, avatar, balance FROM users WHERE id = $1',
      [req.session.userId]
    );
    if (rows[0]) user = { ...rows[0], isAdmin: admins.includes(rows[0].discord_id) };
  }
  res.json({ shopName: SHOP_NAME, user });
});

app.use(express.static(path.join(__dirname, 'public')));

init()
  .then(() => app.listen(PORT, () => console.log(`${SHOP_NAME} รันที่ ${BASE_URL}`)))
  .catch(e => { console.error('เชื่อมฐานข้อมูลไม่สำเร็จ:', e.message); process.exit(1); });
