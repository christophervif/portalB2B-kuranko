const bcrypt = require('bcryptjs');
const db = require('./db');

function requireLogin(req, res, next) {
  if (req.session.user) return next();
  if (req.path.startsWith('/api/')) return res.status(401).json({ error: 'Sesión expirada' });
  // Recordar a dónde iba (solo páginas, no archivos como /favicon.ico)
  if (req.method === 'GET' && !/\.[a-z0-9]+$/i.test(req.path)) req.session.volverA = req.originalUrl;
  res.redirect('/login');
}

function requireAdmin(req, res, next) {
  if (req.session.user && req.session.user.rol === 'admin') return next();
  res.status(403).render('error', { titulo: 'Sin permiso', mensaje: 'Solo un administrador puede ver esta sección.' });
}

// Crea el primer administrador si la tabla de usuarios está vacía.
// Con ADMIN_RESET=true, crea o restablece el usuario ADMIN_EMAIL con ADMIN_PASSWORD (para recuperar el acceso).
async function asegurarAdmin() {
  if (process.env.ADMIN_RESET === 'true') {
    const email = (process.env.ADMIN_EMAIL || '').toLowerCase().trim();
    const pass = process.env.ADMIN_PASSWORD || '';
    if (!email || pass.length < 8) {
      console.warn('ADMIN_RESET: faltan ADMIN_EMAIL o ADMIN_PASSWORD (mínimo 8 caracteres). No se cambió nada.');
    } else {
      const hash = await bcrypt.hash(pass, 10);
      const r = await db.query(
        `UPDATE usuarios SET password_hash = $2, rol = 'admin', activo = TRUE WHERE lower(email) = $1`, [email, hash]);
      if (!r.rowCount) {
        await db.query(`INSERT INTO usuarios (nombre, email, password_hash, rol) VALUES ($1,$2,$3,'admin')`,
          [process.env.ADMIN_NOMBRE || 'Administrador', email, hash]);
      }
      console.log(`ADMIN_RESET: acceso restablecido para ${email}. Quita la variable ADMIN_RESET.`);
    }
  }
  const r = await db.one('SELECT count(*)::int AS n FROM usuarios');
  if (r.n > 0) return;
  const email = (process.env.ADMIN_EMAIL || 'admin@taller.local').toLowerCase().trim();
  const pass = process.env.ADMIN_PASSWORD || 'cambiar123';
  const hash = await bcrypt.hash(pass, 10);
  await db.query(
    `INSERT INTO usuarios (nombre, email, password_hash, rol) VALUES ($1,$2,$3,'admin')`,
    [process.env.ADMIN_NOMBRE || 'Administrador', email, hash]
  );
  console.log(`Usuario administrador creado: ${email}`);
  if (!process.env.ADMIN_PASSWORD) {
    console.warn('ATENCIÓN: se usó la contraseña por defecto "cambiar123". Cámbiala al entrar.');
  }
}

function rutas(app) {
  app.get('/login', (req, res) => {
    if (req.session.user) return res.redirect('/');
    res.render('login', { error: null, email: '' });
  });

  app.post('/login', async (req, res) => {
    const email = String(req.body.email || '').toLowerCase().trim();
    const pass = String(req.body.password || '');
    const u = await db.one('SELECT * FROM usuarios WHERE email = $1 AND activo', [email]);
    if (!u || !(await bcrypt.compare(pass, u.password_hash))) {
      return res.status(401).render('login', { error: 'Correo o contraseña incorrectos.', email });
    }
    const volverA = req.session.volverA;
    req.session.regenerate((err) => {
      if (err) return res.status(500).send('Error de sesión');
      req.session.user = { id: u.id, nombre: u.nombre, email: u.email, rol: u.rol };
      res.redirect(volverA && volverA.startsWith('/') && !volverA.startsWith('//') ? volverA : '/');
    });
  });

  app.post('/logout', (req, res) => {
    req.session.destroy(() => res.redirect('/login'));
  });
}

module.exports = { requireLogin, requireAdmin, asegurarAdmin, rutas };
