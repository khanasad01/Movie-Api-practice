const express = require('express');
const jwt = require('jsonwebtoken');
const cookiesParser = require('cookie-parser');
const dotenv = require('dotenv');
const fs = require('fs');
const path = require('path');
const uuid = require('uuid');
dotenv.config();

const app = express();
app.use(express.json());
app.use(cookiesParser());
const PORT = process.env.PORT || 3000;

const JWT_SECRET = process.env.JWT_SECRET || 'secret';
const API_KEY = process.env.API_KEY || null;
const DATA_DIR = path.join(__dirname, 'data');
const DB_FILE = path.join(DATA_DIR, 'movies.json');

  
async function ensureDB() {
  try {
    await fs.mkdir(DATA_DIR, { recursive: true });
    try { await fs.access(DB_FILE); } catch { await fs.writeFile(DB_FILE, '[]', 'utf-8'); }
  } catch (err) { console.error('Ensure DB error', err); }
}

async function readDB() {
  try {
    const raw = await fs.readFile(DB_FILE, 'utf-8');
    try {
      const data = JSON.parse(raw);
      if (!Array.isArray(data)) throw new Error();
      return data;
    } catch {
      const bak = DB_FILE + '.bak.' + Date.now();
      await fs.writeFile(bak, raw, 'utf-8');
      await fs.writeFile(DB_FILE, '[]', 'utf-8');
      return [];
    }
  } catch {
    await ensureDB();
    return [];
  }
}

async function writeDB(data) {
  const tmp = DB_FILE + '.tmp';
  await fs.writeFile(tmp, JSON.stringify(data, null, 2), 'utf-8');
  await fs.rename(tmp, DB_FILE);
}
async function requireAuth(req, res, next) {
  try {
    const apiKey = req.header('x-api-key');
    if (API_KEY && apiKey && apiKey === API_KEY) {
      req.user = { userId: 'api-key-user', username: 'api-key', isAdmin: false };
      return next();
    }

    const authHeader = req.header('authorization');
    if (!authHeader) return res.status(401).json({ error: 'Authorization required' });
    const parts = authHeader.split(' ');
    if (parts.length !== 2 || parts[0] !== 'Bearer') return res.status(401).json({ error: 'Malformed header' });

    const token = parts[1];
    const payload = jwt.verify(token, JWT_SECRET);
    req.user = { userId: payload.userId, username: payload.username, isAdmin: payload.isAdmin || false };
    next();
  } catch (err) {
    res.status(401).json({ error: 'Invalid or expired token' });
  }
}

async function optionalAuth(req, res, next) {
  try {
    const authHeader = req.header('authorization');
    if (!authHeader) return next();
    const parts = authHeader.split(' ');
    if (parts.length !== 2 || parts[0] !== 'Bearer') return next();
    const token = parts[1];
    try {
      const payload = jwt.verify(token, JWT_SECRET);
      req.user = { userId: payload.userId, username: payload.username, isAdmin: payload.isAdmin || false };
    } catch {}
    next();
  } catch {
    next();
  }
}
ensureDB();

// ======== Routes ========

// Home
app.get('/', (req, res) => res.json({ message: 'Movie Review API running' }));

// POST /api/movies - Add review
app.post('/api/movies', requireAuth, async (req, res) => {
  try {
    const { movieTitle, director, reviewText, rating, genres } = req.body;
    const user = req.user;

    if (!movieTitle || !director || !reviewText) return res.status(400).json({ error: 'movieTitle, director and reviewText are required' });
    if (typeof rating !== 'number' || rating < 1 || rating > 10) return res.status(400).json({ error: 'rating must be 1-10' });

    const db = await readDB();
    const duplicate = db.find(r => r.movieTitle.toLowerCase() === movieTitle.toLowerCase() && r.userId === user.userId);
    if (duplicate) return res.status(409).json({ error: 'Duplicate review for this movie' });

    const now = new Date().toISOString();
    const review = {
      id: uuidv4(),
      movieTitle,
      director,
      reviewText,
      rating,
      genres: Array.isArray(genres) ? genres : [],
      userId: user.userId,
      username: user.username || null,
      status: 'pending',
      createdAt: now,
      updatedAt: now
    };

    db.push(review);
    await writeDB(db);
    res.status(201).json(review);
  } catch (err) {
    res.status(500).json({ error: 'Internal server error' });
  }
});

// GET /api/movies - List reviews
app.get('/api/movies', optionalAuth, async (req, res) => {
  try {
    const { director, rating, status, sortBy, order } = req.query;
    let db = await readDB();

    if (director) db = db.filter(r => r.director.toLowerCase() === director.toLowerCase());
    if (rating) db = db.filter(r => Number(r.rating) === Number(rating));
    if (status) db = db.filter(r => r.status === status);

    if (sortBy) {
      const ord = (order || 'desc') === 'asc' ? 1 : -1;
      if (sortBy === 'rating') db.sort((a, b) => (a.rating - b.rating) * ord);
      if (sortBy === 'date') db.sort((a, b) => (new Date(a.createdAt) - new Date(b.createdAt)) * ord);
    }

    res.json(db);
  } catch (err) {
    res.status(500).json({ error: 'Internal server error' });
  }
});

// PUT /api/movies/:id - Update review
app.put('/api/movies/:id', requireAuth, async (req, res) => {
  try {
    const id = req.params.id;
    const { reviewText, rating, genres } = req.body;
    const user = req.user;

    const db = await readDB();
    const idx = db.findIndex(r => r.id === id);
    if (idx === -1) return res.status(404).json({ error: 'Review not found' });

    const review = db[idx];
    if (review.userId !== user.userId) return res.status(403).json({ error: 'Not authorized' });

    if (rating !== undefined) {
      if (typeof rating !== 'number' || rating < 1 || rating > 10) return res.status(400).json({ error: 'rating must be 1-10' });
      review.rating = rating;
    }
    if (reviewText !== undefined) review.reviewText = reviewText;
    if (genres !== undefined) review.genres = Array.isArray(genres) ? genres : review.genres;

    review.updatedAt = new Date().toISOString();
    db[idx] = review;
    await writeDB(db);
    res.json(review);
  } catch (err) {
    res.status(500).json({ error: 'Internal server error' });
  }
});

// DELETE /api/movies/:id - Delete review
app.delete('/api/movies/:id', requireAuth, async (req, res) => {
  try {
    const id = req.params.id;
    const user = req.user;

    const db = await readDB();
    const idx = db.findIndex(r => r.id === id);
    if (idx === -1) return res.status(404).json({ error: 'Review not found' });

    const review = db[idx];
    if (review.userId !== user.userId && !user.isAdmin) return res.status(403).json({ error: 'Not authorized' });

    db.splice(idx, 1);
    await writeDB(db);
    res.json({ message: 'Review deleted successfully' });
  } catch (err) {
    res.status(500).json({ error: 'Internal server error' });
  }
});

// ======== Start Server ========
app.listen(PORT, () => console.log(`Server running on port ${PORT}`));