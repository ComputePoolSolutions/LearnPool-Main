const express = require('express');
const http = require('http');
const db = require('./db');
const dotenv = require('dotenv');
const cors = require('cors');
const { Server } = require('socket.io');
const path = require('path');
const fs = require('fs');
const jwt = require('jsonwebtoken');
const User = require('./models/User');
const LiveSession = require('./models/LiveSession');

// Always read backend/.env (whatever folder the server is started from), and let it OVERRIDE any older
// GEMINI_API_KEY already stored in the terminal/system environment (the usual reason a new key "does nothing").
dotenv.config({ path: path.join(__dirname, '.env'), override: true, quiet: true });
{
  const { getApiKey, keyHint } = require('./utils/gemini');
  console.log(`AI tutor key: ${getApiKey() ? keyHint(getApiKey()) : 'not set'}`);
}

// Ensure uploads folder exists
if (!fs.existsSync('uploads')) {
  fs.mkdirSync('uploads');
}

const app = express();
const server = http.createServer(app);
const allowedOrigins = (process.env.CLIENT_ORIGIN || 'http://localhost:5173').split(',').map(x => x.trim());
// While developing (no CLIENT_ORIGIN set, not production) any localhost / 127.0.0.1 address may call the API,
// so opening the site as http://127.0.0.1:5173 does not silently break every request.
const isDevOrigin = origin => !process.env.CLIENT_ORIGIN && process.env.NODE_ENV !== 'production' && /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin || '');
const corsOrigin = (origin, callback) => callback(null, !origin || allowedOrigins.includes(origin) || isDevOrigin(origin));
const io = new Server(server, {
  cors: {
    origin: corsOrigin,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE']
  }
});

app.use(cors({ origin: corsOrigin }));
app.use(express.json());
app.use('/uploads', (req, res, next) => (req.path.startsWith('/library/') || req.path.startsWith('/learning/') || req.path.startsWith('/submissions/')) ? res.sendStatus(404) : next(), express.static(path.join(__dirname, 'uploads')));

// Make io accessible in routes
app.set('io', io);

io.use(async (socket, next) => {
  try {
    if (!process.env.JWT_SECRET) return next(new Error('Authentication required'));
    const token = socket.handshake.auth?.token;
    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    const user = await User.findById(decoded.id).select('name role status isApproved');
    if (!user || user.status !== 'active' || (['faculty','instructor'].includes(user.role) && !user.isApproved)) return next(new Error('Authentication required'));
    socket.data.user = user;
    next();
  } catch { next(new Error('Authentication required')); }
});

// Answers even when the database is not connected, so people can tell "server is down" from "database problem".
app.get('/api/health', (req, res) => {
  const credentials = require('./utils/credentials');
  res.json({ success: true, server: 'up', database: db.connection.readyState === 1 ? 'connected' : 'not connected', authProvider: credentials.providerName(), demoMode: require('./utils/demo').demoEnabled(), aiTutor: !!process.env.GEMINI_API_KEY, aiKey: require('./utils/gemini').keyHint(require('./utils/gemini').getApiKey()) });
});

// Refuse API work until Firestore is reachable.
app.use('/api', (req, res, next) => {
  if (db.connection.readyState !== 1) {
    return res.status(503).json({ success: false, message: 'Database is not connected. Wait for "Firestore connected" in the backend terminal and retry.' });
  }
  next();
});

// Routes
app.use('/api/auth', require('./routes/auth'));
app.use('/api/courses', require('./routes/courses'));
app.use('/api/modules', require('./routes/modules'));
app.use('/api/tests', require('./routes/tests'));
app.use('/api/users', require('./routes/users'));
app.use('/api/discussions', require('./routes/discussions'));
app.use('/api/ai', require('./routes/ai'));
app.use('/api/analytics', require('./routes/analytics'));
app.use('/api/progress', require('./routes/progress'));
app.use('/api/tracking', require('./routes/tracking'));
app.use('/api/workspace', require('./routes/workspace'));
app.use('/api/certificates', require('./routes/certificates'));
// Socket.io for live class and chat
io.on('connection', (socket) => {
  socket.on('join-live', async (roomId) => {
    if (typeof roomId !== 'string' || roomId.length > 100) return;
    const session = await LiveSession.findOne({ roomId }).populate({ path: 'module', populate: { path: 'course' } });
    const course = session?.module?.course;
    const user = socket.data.user;
    if (!course || (user.role !== 'admin' && String(course.faculty) !== String(user._id) && !course.students.some(id => String(id) === String(user._id)))) return;
    socket.join(roomId);
    socket.to(roomId).emit('user-joined', { name: user.name });
  });

  socket.on('send-message', ({ roomId, message } = {}) => {
    if (typeof roomId !== 'string' || !socket.rooms.has(roomId) || typeof message !== 'string') return;
    const safeMessage = message.trim().slice(0, 1000);
    if (safeMessage) io.to(roomId).emit('receive-message', { message: safeMessage, senderName: socket.data.user.name });
  });
});


app.get("/", (req, res) => {
  res.send("Backend API is running successfully");
});

const PORT = process.env.PORT || 5000;
app.use((err, req, res, next) => {
  console.error(err.message);
  if (res.headersSent) return next(err);
  const known = err.status ? null : require('./utils/describeError').describeError(err);
  if (known) return res.status(known.status).json({ success: false, message: known.message });
  res.status(err.status || 500).json({ success: false, message: err.status ? err.message : 'Something went wrong. Please try again.' });
});

// A stray failed promise should be logged, not take the whole API down for everyone.
process.on('unhandledRejection', reason => console.error('Unhandled rejection:', reason && reason.message ? reason.message : reason));
async function startServer() {
  try {
    const { demoEnabled } = require('./utils/demo');
    if (process.env.DEMO_LOGIN_MODE === 'true' && process.env.NODE_ENV === 'production') console.warn('DEMO_LOGIN_MODE is ignored because NODE_ENV=production. Real authentication stays on.');
    if (demoEnabled()) console.warn('DEMO LOGIN MODE is ON: any email and password signs in (new emails become students). Never use this in production.');
    const { runSetupCheck, printSetupCheck } = require('./utils/setupCheck');
    const check = runSetupCheck();
    printSetupCheck(check);
    if (check.problems.length) process.exit(1);
    await db.connect();
    console.log('Firestore connected');
    server.listen(PORT, () => console.log('Server running on port ' + PORT));
  } catch (error) {
    const friendly = require('./utils/describeError').describeError(error);
    console.error('Firestore connection error:', error.message);
    if (friendly) console.error('→ ' + friendly.message);
    else if (/Project Id|credential/i.test(error.message)) console.error('→ No usable Firebase credentials. Save your service-account key as backend/serviceAccountKey.json (see README.md).');
    process.exit(1);
  }
}

startServer();

