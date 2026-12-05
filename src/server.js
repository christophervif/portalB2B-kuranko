require('dotenv').config({ quiet: true });

const path = require('path');
const express = require('express');
const session = require('express-session');
const PgSession = require('connect-pg-simple')(session);

const db = require('./db');
const { migrate } = require('./migrate');
const auth = require('./auth');
const h = require('./helpers');

// Versión de los archivos estáticos: cambia cuando cambian, así el navegador no usa una copia vieja
const crypto = require('crypto');
const fs = require('fs');
const VERSION_ESTATICOS = crypto.createHash('sha1')
  .update(Buffer.concat(['styles.css', 'app.js', 'anotar.js', 'informe.js', 'publico.js', 'repuestos.js', 'icono.svg', 'og-aviante.jpg', 'favicon.ico', 'apple-touch-icon.png', 'manifest.webmanifest']
    .map((f) => fs.readFileSync(path.join(__dirname, 'public', f)))))
  .digest('hex').slice(0, 10);

const app = express();
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));
app.set('trust proxy', 1); // Railway pone un proxy HTTPS delante
app.disable('x-powered-by');

app.use(express.urlencoded({ extended: true }));
app.use(express.json());
app.use((req, res, next) => { if (!req.body) req.body = {}; next(); }); // Express 5 deja body sin definir si no hay cuerpo
app.use('/static', express.static(path.join(__dirname, 'public'), { maxAge: '1h' }));

if (!process.env.SESSION_SECRET && process.env.NODE_ENV === 'production') {
  console.warn('ATENCIÓN: define SESSION_SECRET con un valor largo y aleatorio.');
}

app.use(session({
  store: new PgSession({ pool: db.pool, tableName: 'sesiones', createTableIfMissing: true }),
  name: 'taller.sid',
  secret: process.env.SESSION_SECRET || 'solo-para-desarrollo',
  resave: false,
  saveUninitialized: false,
  cookie: {
    maxAge: 1000 * 60 * 60 * 24 * 30,
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
  },
}));

app.use((req, res, next) => {
  res.locals.h = h;
  res.locals.v = VERSION_ESTATICOS;
  res.locals.kurankoModo = require('./stock').config().modo === 'kuranko';
  res.locals.user = req.session.user || null;
  res.locals.ruta = req.path;
  res.locals.flash = req.session.flash || null;
  delete req.session.flash;
  req.flash = (tipo, msg) => { req.session.flash = { tipo, msg }; };
  next();
});

// Íconos que los navegadores y celulares piden directamente en la raíz
const enviarIcono = (archivo) => (req, res) => res.sendFile(path.join(__dirname, 'public', archivo), { maxAge: '7d' });
app.get('/favicon.ico', enviarIcono('favicon.ico'));
app.get(['/apple-touch-icon.png', '/apple-touch-icon-precomposed.png'], enviarIcono('apple-touch-icon.png'));
app.get('/salud', (req, res) => res.json({ ok: true }));

// Rutas públicas
auth.rutas(app);
app.use(require('./routes/publico'));

// Todo lo demás requiere sesión
app.use(auth.requireLogin);
app.use(require('./routes/inicio'));
app.use(require('./routes/ordenes'));
app.use(require('./routes/clientes'));
app.use(require('./routes/motores'));
app.use(require('./routes/repuestos'));
app.use(require('./routes/informe'));
app.use(require('./routes/fotos'));
app.use(require('./routes/audios'));
app.use(require('./routes/catalogo'));
app.use(require('./routes/admin'));

app.use((req, res) => {
  res.status(404).render('error', { titulo: 'No encontrado', mensaje: 'La página que buscas no existe.' });
});

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  console.error(err);
  if (req.path.startsWith('/api/')) return res.status(500).json({ error: err.message });
  res.status(500).render('error', { titulo: 'Error', mensaje: 'Ocurrió un error inesperado. Intenta de nuevo.' });
});

const PORT = process.env.PORT || 3000;

migrate()
  .then(auth.asegurarAdmin)
  .then(() => require('./config').cargarTipos())
  .then(() => app.listen(PORT, () => {
    console.log(`Servicios del taller en http://localhost:${PORT}`);
    require('./nube').iniciar();
    require('./kuranko-clientes').iniciar();
    require('./archivo').iniciar();
  }))
  .catch((e) => { console.error('No se pudo iniciar:', e.message); process.exit(1); });
