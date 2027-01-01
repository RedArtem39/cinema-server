require('dotenv').config();
const express = require('express');
const cors = require('cors');
const axios = require('axios');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const os = require('os');
const { exec, execFile, spawn } = require('child_process');
const http = require('http');
const { Server } = require('socket.io');
const { parseEpisodes, isVideoFile } = require('./episodeParser');
const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: '*' } });

let torrentClient = null;
import('webtorrent').then(mod => {
    torrentClient = new mod.default();
}).catch(err => console.error("Failed to load webtorrent", err));

// webtorrent иногда роняет необработанное отклонение промиса из-за внутренней
// гонки состояний при обрыве пира (Torrent._request/trySelectWire). В Node это
// по умолчанию убивает весь процесс — то есть один битый торрент кладёт вообще
// все стримы и подключения. Логируем и продолжаем работу вместо краша.
process.on('unhandledRejection', (err) => {
    console.error('Unhandled rejection (сервер продолжает работу):', err);
});
process.on('uncaughtException', (err) => {
    console.error('Uncaught exception (сервер продолжает работу):', err);
});

app.use(cors());
app.use(express.json());

const MOVIES_DIR = path.join(__dirname, 'movies');
// Тайминги и share-ссылки. В Docker указывает на volume, иначе пересборка контейнера их сотрёт.
const DATA_DIR = process.env.DATA_DIR || __dirname;
const PROGRESS_FILE = path.join(DATA_DIR, 'progress.json');
const SHARES_FILE = path.join(DATA_DIR, 'shares.json');

if (!fs.existsSync(MOVIES_DIR)) fs.mkdirSync(MOVIES_DIR);
fs.mkdirSync(DATA_DIR, { recursive: true });
if (!fs.existsSync(PROGRESS_FILE)) fs.writeFileSync(PROGRESS_FILE, '{}');
if (!fs.existsSync(SHARES_FILE)) fs.writeFileSync(SHARES_FILE, '{}');

// yt-dlp: путь можно переопределить через YTDLP_PATH (например на Windows)
const YTDLP = process.env.YTDLP_PATH || 'yt-dlp';

// Безопасно резолвит относительный путь внутри MOVIES_DIR. Возвращает null,
// если путь выходит за пределы (../, соседние папки вида movies-evil и т.п.).
function safePath(rel) {
    const p = path.resolve(MOVIES_DIR, rel || '');
    return (p === MOVIES_DIR || p.startsWith(MOVIES_DIR + path.sep)) ? p : null;
}

// На Windows yt-dlp.exe держит работу в дочернем процессе, обычный kill() его не останавливает
function killProcess(proc) {
    if (process.platform === 'win32' && proc.pid) execFile('taskkill', ['/PID', String(proc.pid), '/T', '/F'], () => {});
    else proc.kill();
}

const isHttpUrl = (u) => typeof u === 'string' && /^https?:\/\//i.test(u.trim());

// Разбирает заголовок Range. null — нет Range, 'invalid' — отдать 416.
function parseRange(header, size) {
    if (!header) return null;
    const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
    if (!m || (m[1] === '' && m[2] === '')) return 'invalid';
    let start, end;
    if (m[1] === '') {            // bytes=-500 — последние 500 байт
        const n = parseInt(m[2], 10);
        start = Math.max(size - n, 0);
        end = size - 1;
    } else {
        start = parseInt(m[1], 10);
        end = m[2] === '' ? size - 1 : Math.min(parseInt(m[2], 10), size - 1);
    }
    if (start > end || start >= size) return 'invalid';
    return { start, end };
}

let currentMpvProcess = null;
const activeDownloads = {};

// Helper: load progress
function getProgress() {
    let raw;
    try {
        raw = fs.readFileSync(PROGRESS_FILE, 'utf8');
    } catch (err) {
        if (err.code === 'ENOENT') return {};
        throw err; // файл есть, но не читается: вернуть {} — значит затереть его следующей записью
    }
    try {
        return JSON.parse(raw);
    } catch {
        const backup = `${PROGRESS_FILE}.broken-${Date.now()}`;
        fs.renameSync(PROGRESS_FILE, backup);
        console.error(`progress.json повреждён, сохранён как ${backup}`);
        return {};
    }
}

// Helper: save progress
// Атомарная запись: пишем во временный файл и переименовываем, чтобы падение
// посреди записи не оставило битый JSON.
function writeJsonAtomic(file, data) {
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
    fs.renameSync(tmp, file);
}

function saveProgress(data) {
    writeJsonAtomic(PROGRESS_FILE, data);
}

function getShares() {
    try { return JSON.parse(fs.readFileSync(SHARES_FILE, 'utf8')); } catch { return {}; }
}

function saveShares(data) {
    writeJsonAtomic(SHARES_FILE, data);
}


// Socket.IO events
io.on('connection', (socket) => {
    console.log('Client connected:', socket.id);
    socket.emit('active_downloads', Object.values(activeDownloads).map(d => ({ id: d.id, title: d.title, url: d.url, progress: d.progress, speed: d.speed })));
    
    // Sync viewing rooms
    socket.on('join_room', (room) => {
        if (typeof room !== 'string' || !room) return;
        socket.join(room);
        console.log(`Socket ${socket.id} joined room ${room}`);
    });
    socket.on('sync_play', (data) => {
        if (!data || typeof data.room !== 'string' || !data.room) return;
        socket.to(data.room).emit('sync_play', data.time);
    });
    socket.on('sync_pause', (data) => {
        if (!data || typeof data.room !== 'string' || !data.room) return;
        socket.to(data.room).emit('sync_pause', data.time);
    });
    socket.on('sync_seek', (data) => {
        if (!data || typeof data.room !== 'string' || !data.room) return;
        socket.to(data.room).emit('sync_seek', data.time);
    });
});


// Broadcast downloads update
function broadcastDownloads() {
    io.emit('active_downloads', Object.values(activeDownloads).map(d => ({ id: d.id, title: d.title, url: d.url, progress: d.progress, speed: d.speed })));
}

// Broadcast movies update
function broadcastMovies() {
    io.emit('movies_updated');
}

// API: Получить список фильмов
app.get('/api/movies', (req, res) => {
    const folder = req.query.folder || '';
    const dirPath = safePath(folder);
    if (!dirPath) return res.status(403).json({error: 'Forbidden'});
    if (!fs.existsSync(dirPath)) return res.json([]);

    fs.readdir(dirPath, { withFileTypes: true }, (err, files) => {
        if (err) return res.status(500).json({ error: 'Failed to read directory' });

        const items = [];
        let progressData = {};
        try { progressData = getProgress(); } catch (e) { console.error('Не читается progress.json:', e.message); }

        let episodesSidecar = [];
        try {
            const sidecarPath = path.join(dirPath, 'episodes.json');
            if (fs.existsSync(sidecarPath)) episodesSidecar = JSON.parse(fs.readFileSync(sidecarPath, 'utf8'));
        } catch (e) {}
        const episodeByFileName = new Map(episodesSidecar.map(e => [e.fileName, e]));

        files.forEach(dirent => {
            const file = dirent.name;
            if (dirent.isDirectory()) {
                const folderDirPath = path.join(dirPath, file);
                let coverUrl = 'folder_icon';
                const folderPrefix = folder ? `${folder}/${file}` : file;

                if (fs.existsSync(path.join(folderDirPath, 'poster.jpg'))) {
                    coverUrl = `http://${req.hostname}:5000/api/static/${encodeURIComponent(folderPrefix + '/poster.jpg')}`;
                } else if (fs.existsSync(path.join(folderDirPath, 'poster.webp'))) {
                    coverUrl = `http://${req.hostname}:5000/api/static/${encodeURIComponent(folderPrefix + '/poster.webp')}`;
                } else if (fs.existsSync(path.join(folderDirPath, 'cover.jpg'))) {
                    coverUrl = `http://${req.hostname}:5000/api/static/${encodeURIComponent(folderPrefix + '/cover.jpg')}`;
                } else if (fs.existsSync(path.join(folderDirPath, 'cover.webp'))) {
                    coverUrl = `http://${req.hostname}:5000/api/static/${encodeURIComponent(folderPrefix + '/cover.webp')}`;
                }

                items.push({
                    type: 'folder',
                    id: file,
                    title: file,
                    filename: file,
                    poster: coverUrl
                });
            } else if (file.endsWith('.mp4') || file.endsWith('.mkv') || file.endsWith('.webm')) {
                const title = file.replace(/\.[^/.]+$/, "");
                const infoJsonPath = path.join(dirPath, title + '.info.json');
                const oldJsonPath = path.join(dirPath, title + '.json');
                let metadata = {};
                
                if (fs.existsSync(infoJsonPath)) {
                    try { metadata = JSON.parse(fs.readFileSync(infoJsonPath, 'utf8')); } catch (e) {}
                } else if (fs.existsSync(oldJsonPath)) {
                    try { metadata = JSON.parse(fs.readFileSync(oldJsonPath, 'utf8')); } catch (e) {}
                }

                let coverUrl = 'https://via.placeholder.com/300x450?text=No+Cover';
                const staticPathPrefix = folder ? `${folder}/` : '';
                if (fs.existsSync(path.join(dirPath, title + '.webp'))) {
                    coverUrl = `http://${req.hostname}:5000/api/static/${encodeURIComponent(staticPathPrefix + title + '.webp')}`;
                } else if (fs.existsSync(path.join(dirPath, title + '.jpg'))) {
                    coverUrl = `http://${req.hostname}:5000/api/static/${encodeURIComponent(staticPathPrefix + title + '.jpg')}`;
                } else if (metadata.thumbnail || metadata.cover) {
                    coverUrl = metadata.thumbnail || metadata.cover;
                }

                const epInfo = episodeByFileName.get(file);

                items.push({
                    type: 'video',
                    id: file,
                    title: metadata.title || title,
                    filename: folder ? `${folder}/${file}` : file,
                    poster: coverUrl,
                    synopsis: metadata.description || metadata.synopsis || '',
                    uploader: metadata.uploader || 'YouTube',
                    progress: progressData[folder ? `${folder}/${file}` : file] || { time: 0, duration: 0 },
                    episode: epInfo?.episode ?? null,
                    episodeSource: epInfo?.source ?? null
                });
            }
        });

        // Серии с распознанным номером — по порядку серий; нераспознанные (или
        // папки) остаются в исходном порядке, ничего не скрываем и не додумываем.
        const folderItems = items.filter(i => i.type === 'folder');
        const videoItems = items.filter(i => i.type === 'video');
        const withEpisode = videoItems.filter(i => i.episode != null).sort((a, b) => a.episode - b.episode);
        const withoutEpisode = videoItems.filter(i => i.episode == null);

        res.json([...folderItems, ...withEpisode, ...withoutEpisode]);
    });
});

app.get('/api/steam/start', (req, res) => {
    const p = spawn('steam', [], { env: { ...process.env, DISPLAY: ':99' }, detached: true, stdio: 'ignore' });
    p.on('error', (err) => console.error(err));
    p.unref();
    res.json({ success: true });
});

// API: Получить IP адреса сервера
app.get('/api/ips', (req, res) => {
    const interfaces = os.networkInterfaces();
    const ips = [];
    for (const name of Object.keys(interfaces)) {
        for (const iface of interfaces[name]) {
            if (iface.family === 'IPv4' && !iface.internal) {
                ips.push({ name, ip: iface.address });
            }
        }
    }
    for (const extra of (process.env.EXTRA_IPS || '').split(',')) {
        const [name, ip] = extra.split('=').map(x => x && x.trim());
        if (name && ip) ips.push({ name, ip });
    }
    res.json(ips);
});

// API: Создать Share-ссылку
app.post('/api/share', (req, res) => {
    const { target, type } = req.body; // target: filename or folder name
    if (!target) return res.status(400).json({ error: 'Target required' });
    
    const token = crypto.randomBytes(8).toString('hex');
    const db = getShares();
    db[token] = { target, type, createdAt: Date.now() };
    saveShares(db);
    
    res.json({ token });
});

// API: Получить инфу по Share-токену
app.get('/api/share/:token', (req, res) => {
    const db = getShares();
    const share = db[req.params.token];
    if (!share) return res.status(404).json({ error: 'Invalid share token' });
    
    res.json(share);
});



// API: Отдать статический файл (постер/субтитры)
app.get(/^\/api\/static\/(.+)$/, (req, res) => {
    const filename = req.params[0];
    const filePath = safePath(filename);
    if (!filePath) return res.status(403).send('Forbidden');
    if (fs.existsSync(filePath)) {
        res.sendFile(filePath);
    } else {
        res.status(404).send('Not found');
    }
});

// API: Свежая точка просмотра одного файла
app.get('/api/progress', (req, res) => {
    const { filename } = req.query;
    if (!filename) return res.status(400).json({ error: 'Filename required' });
    res.json(getProgress()[filename] || { time: 0, duration: 0 });
});

// API: Сохранить прогресс просмотра
// ageMs (необязательно) — сколько точка пролежала у клиента без связи. Возраст, а не
// время клиента: часы на телефоне и сервере могут расходиться.
app.post('/api/progress', (req, res) => {
    const { filename, time, duration, ageMs } = req.body || {};
    if (!filename || typeof filename !== 'string') return res.status(400).json({ error: 'Filename required' });
    if (!Number.isFinite(time) || !Number.isFinite(duration)) {
        return res.status(400).json({ error: 'time and duration must be numbers' });
    }

    const updatedAt = Date.now() - (Number.isFinite(ageMs) ? Math.max(0, ageMs) : 0);
    const db = getProgress();
    const current = db[filename];
    if (current?.updatedAt > updatedAt) {
        // пока клиент был офлайн, с другого устройства посмотрели дальше
        return res.json({ success: true, stale: true, progress: current });
    }
    const progress = { time, duration, updatedAt };
    db[filename] = progress;
    saveProgress(db);
    io.emit('progress_updated', { filename, progress });
    res.json({ success: true, progress });
});

// API: Поиск по YouTube
app.get('/api/youtube/search', (req, res) => {
    const q = req.query.q;
    if (!q) return res.status(400).json({ error: 'Query required' });

    // Use yt-dlp to search (top 20 results)
    execFile(YTDLP, [`ytsearch20:${String(q)}`, '--dump-json', '--flat-playlist'], { maxBuffer: 1024 * 1024 * 10 }, (err, stdout, stderr) => {
        if (err && stdout.trim() === '') {
            console.error(stderr);
            return res.status(500).json({ error: 'Search failed' });
        }
        const lines = stdout.split('\n').filter(l => l.trim() !== '');
        const results = lines.map(l => {
            try { return JSON.parse(l); } catch (e) { return null; }
        }).filter(item => item !== null);
        
        res.json(results);
    });
});

// API: Получить видеопоток (Streaming)
app.get(/^\/api\/stream\/(.+)$/, (req, res) => {
    const filePath = safePath(req.params[0]);
    if (!filePath) return res.status(403).send('Forbidden');

    let stat;
    try { stat = fs.statSync(filePath); } catch { return res.status(404).send('File not found'); }
    if (!stat.isFile()) return res.status(404).send('File not found');

    const fileSize = stat.size;
    const range = parseRange(req.headers.range, fileSize);
    const contentType = { '.mkv': 'video/x-matroska', '.webm': 'video/webm' }[path.extname(filePath).toLowerCase()] || 'video/mp4';

    if (range === 'invalid') {
        res.writeHead(416, { 'Content-Range': `bytes */${fileSize}` });
        return res.end();
    }

    let file;
    if (range) {
        res.writeHead(206, {
            'Content-Range': `bytes ${range.start}-${range.end}/${fileSize}`,
            'Accept-Ranges': 'bytes',
            'Content-Length': range.end - range.start + 1,
            'Content-Type': contentType,
        });
        file = fs.createReadStream(filePath, { start: range.start, end: range.end });
    } else {
        res.writeHead(200, {
            'Accept-Ranges': 'bytes',
            'Content-Length': fileSize,
            'Content-Type': contentType,
        });
        file = fs.createReadStream(filePath);
    }
    file.on('error', () => res.destroy());
    res.on('close', () => file.destroy());
    file.pipe(res);
});

// API: Стриминг файла прямо из торрента, не дожидаясь полной докачки.
// file.createReadStream сам приоритезирует нужные куски и стримит по готовности
// (см. webtorrent/lib/file-iterator.js).
app.get('/api/torrent/stream/:infoHash/:fileIndex', (req, res) => {
    const torrent = torrentClient?.torrents.find(t => t.infoHash === req.params.infoHash);
    if (!torrent) return res.status(404).send('Torrent not found');

    const file = torrent.files[parseInt(req.params.fileIndex, 10)];
    if (!file) return res.status(404).send('File not found');

    const fileSize = file.length;
    const range = parseRange(req.headers.range, fileSize);
    if (range === 'invalid') {
        res.writeHead(416, { 'Content-Range': `bytes */${fileSize}` });
        return res.end();
    }

    let stream;
    if (range) {
        res.writeHead(206, {
            'Content-Range': `bytes ${range.start}-${range.end}/${fileSize}`,
            'Accept-Ranges': 'bytes',
            'Content-Length': range.end - range.start + 1,
            'Content-Type': 'video/mp4',
        });
        stream = file.createReadStream({ start: range.start, end: range.end });
    } else {
        res.writeHead(200, {
            'Accept-Ranges': 'bytes',
            'Content-Length': fileSize,
            'Content-Type': 'video/mp4',
        });
        stream = file.createReadStream();
    }

    stream.on('error', () => res.destroy());
    res.on('close', () => stream.destroy());
    stream.pipe(res);
});

// API: Скачать видео
app.post('/api/download', (req, res) => {
    const { url, urls, format_id, type, title } = req.body;
    
    let targetUrls = [];
    if (urls && Array.isArray(urls)) {
        targetUrls = urls.filter(u => u.trim());
    } else if (url) {
        targetUrls = [url];
    }

    if (targetUrls.length === 0) return res.status(400).json({ error: 'URL(s) required' });

    if (!targetUrls.every(isHttpUrl)) return res.status(400).json({ error: 'Only http(s) URLs allowed' });
    if (format_id && !/^[\w.+\-\/\[\]<>=*]+$/.test(String(format_id))) return res.status(400).json({ error: 'Invalid format_id' });

    // Проверяем, это плейлист или одиночное видео
    const isPlaylist = targetUrls[0] && targetUrls[0].includes('list=');
    const outTmpl = isPlaylist ? '%(playlist_title)s/%(playlist_index)s - %(title)s.%(ext)s' : '%(title)s.%(ext)s';
    const outputTemplate = path.join(MOVIES_DIR, outTmpl);
    
    const baseFlags = ['--newline', '--write-info-json', '--write-thumbnail', '--write-subs', '--sub-langs', 'ru,en,uk', '--ignore-errors'];
    
    let args = null;
    if (type === 'best' || !type) {
        args = [...baseFlags, '-f', 'bestvideo+bestaudio/best', '--merge-output-format', 'mkv', '-o', outputTemplate];
    } else if (type === 'audio') {
        args = [...baseFlags, '-x', '--audio-format', 'mp3', '-o', outputTemplate];
    } else if (format_id) {
        args = [...baseFlags, '-f', `${format_id}+bestaudio/best`, '--merge-output-format', 'mkv', '-o', outputTemplate];
    }
    if (!args) return res.status(400).json({ error: 'Invalid download type' });
    args.push('--', ...targetUrls);

    const downloadId = Date.now().toString();
    const dlProcess = execFile(YTDLP, args, { maxBuffer: 1024 * 1024 * 100 }, (error, stdout, stderr) => {
        delete activeDownloads[downloadId];
        broadcastDownloads();
        broadcastMovies(); // Notify frontend to reload grid!
        if (error) console.error(`Download failed: ${stderr}`);
        else console.log(`Download finished.`);
    });
    
    dlProcess.stdout.on('data', (data) => {
        const text = data.toString();
        // Parse: [download]  45.0% of ~10.00MiB at 1.00MiB/s
        const match = text.match(/\[download\]\s+([\d.]+)%\s+.*at\s+([\w./]+)/);
        if (match && activeDownloads[downloadId]) {
            activeDownloads[downloadId].progress = `${match[1]}%`;
            activeDownloads[downloadId].speed = match[2];
            // Broadcast every 5th update or so to avoid spamming
            if (Math.random() < 0.2) broadcastDownloads();
        }
    });
    
    activeDownloads[downloadId] = {
        id: downloadId,
        url: targetUrls.length > 1 ? `${targetUrls.length} links` : targetUrls[0],
        title: targetUrls.length > 1 ? `Массовая загрузка (${targetUrls.length} видео)` : (title || targetUrls[0]),
        type: 'yt-dlp',
        progress: '0%',
        speed: '0',
        process: dlProcess
    };
    
    broadcastDownloads();
    res.json({ status: 'started', downloadId });
});

// API: Удаление фильма/папки
app.delete(/^\/api\/movies\/(.+)$/, (req, res) => {
    const filename = req.params[0];
    if (!filename) return res.status(400).json({ error: 'Filename required' });
    
    const targetPath = safePath(filename);
    if (!targetPath || targetPath === MOVIES_DIR) return res.status(403).send('Forbidden');

    if (fs.existsSync(targetPath)) {
        const stats = fs.statSync(targetPath);
        if (stats.isDirectory()) {
            fs.rmSync(targetPath, { recursive: true, force: true });
            broadcastMovies();
            return res.json({ success: true });
        }
    }

    const dirPath = path.dirname(targetPath);
    const baseNameOnly = path.basename(targetPath, path.extname(targetPath));
    
    const filesToDelete = [
        targetPath,
        path.join(dirPath, `${baseNameOnly}.info.json`),
        path.join(dirPath, `${baseNameOnly}.jpg`),
        path.join(dirPath, `${baseNameOnly}.webp`),
        path.join(dirPath, `${baseNameOnly}.ru.vtt`),
        path.join(dirPath, `${baseNameOnly}.en.vtt`),
    ];

    let deleted = false;
    filesToDelete.forEach(f => {
        if (fs.existsSync(f)) {
            fs.unlinkSync(f);
            deleted = true;
        }
    });

    if (deleted) {
        broadcastMovies();
        res.json({ success: true });
    } else {
        res.status(404).json({ error: 'File not found' });
    }
});

// API: Получить список активных загрузок
app.get('/api/downloads', (req, res) => {
    res.json(Object.values(activeDownloads).map(d => ({ id: d.id, title: d.title, url: d.url, progress: d.progress, speed: d.speed })));
});

// API: Отменить загрузку
app.post('/api/download/cancel', (req, res) => {
    const { downloadId } = req.body;
    if (activeDownloads[downloadId]) {
        killProcess(activeDownloads[downloadId].process);
        delete activeDownloads[downloadId];
        broadcastDownloads();
        return res.json({ success: true });
    }
    res.status(404).json({ error: 'Download not found' });
});

// API: Информация о видео (yt-dlp)
app.post('/api/info', (req, res) => {
    const { url } = req.body;
    if (!url) return res.status(400).json({ error: 'URL required' });

    if (!isHttpUrl(url)) return res.status(400).json({ error: 'Only http(s) URLs allowed' });

    // Используем -I 1:1 чтобы парсер не завис на огромных плейлистах, а взял только первое видео
    execFile(YTDLP, ['-j', '-I', '1:1', '--', url.trim()], { maxBuffer: 1024 * 1024 * 10 }, (error, stdout, stderr) => {
        if (error && stdout.trim() === '') return res.status(500).json({ error: 'Failed to fetch info' });
        try {
            const info = JSON.parse(stdout.trim());
            const formats = info.formats || [];
            
            let displayTitle = info.title;
            if (info.playlist_count) {
                displayTitle = `Плейлист: ${info.playlist_title || info.playlist} (${info.playlist_count} видео)`;
            }
            
            const uniqueFormats = [];
            const seen = new Set();
            for (let f of formats.reverse()) { 
                if (f.vcodec !== 'none' && f.resolution && !seen.has(f.resolution)) {
                    seen.add(f.resolution);
                    uniqueFormats.push({
                        format_id: f.format_id,
                        resolution: f.resolution,
                        ext: f.ext,
                        fps: f.fps ? f.fps + 'fps' : '',
                        filesize: f.filesize ? (f.filesize / 1024 / 1024).toFixed(1) + ' MB' : 'Unknown size'
                    });
                }
            }

            res.json({
                title: displayTitle,
                thumbnail: info.thumbnail,
                description: info.description,
                formats: uniqueFormats
            });
        } catch (err) {
            res.status(500).json({ error: 'Error parsing info' });
        }
    });
});

// API: Torrent Search (Proxy to avoid CORS)
app.get('/api/search_torrents', async (req, res) => {
    try {
        const query = req.query.q;
        if (!query) return res.json([]);
        const response = await axios.get(`https://apibay.org/q.php?q=${encodeURIComponent(query)}`);
        res.json(response.data);
    } catch (err) {
        console.error('Torrent search error:', err.message);
        res.status(500).json({ error: 'Search failed' });
    }
});

// API: Поиск аниме (AniLibria / AniList / Shikimori / Nyaa)
app.get('/api/anime/search', async (req, res) => {
    const q = req.query.q;
    const source = req.query.source || 'anilibria';
    if (!q) return res.json([]);

    const norm = s => (s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
    const titlesOverlap = (a, b) => !!a && !!b && (a === b || a.includes(b) || b.includes(a));

    const anilistQuery = `{ Page(page:1,perPage:30){ media(search:${JSON.stringify(q)},type:ANIME,sort:POPULARITY_DESC){ id title{ romaji english native userPreferred } coverImage{ large } episodes averageScore description(asHtml:false) startDate{ year } format } } }`;

    try {
        if (source === 'anilibria') {
            // AniLibria больше не пополняется новыми релизами, поэтому по умолчанию
            // сливаем её каталог (плеер/торренты) с AniList и Shikimori (охват) для поиска
            const [anilibriaRes, anilistRes, shikimoriRes] = await Promise.allSettled([
                axios.get(`https://anilibria.top/api/v1/app/search/releases?query=${encodeURIComponent(q)}`, {
                    headers: { 'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64)' },
                    timeout: 6000
                }),
                axios.post('https://graphql.anilist.co', { query: anilistQuery }, {
                    headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
                    timeout: 6000
                }),
                axios.get(`https://shikimori.one/api/animes?search=${encodeURIComponent(q)}&limit=20`, {
                    headers: { 'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64)' },
                    timeout: 6000
                })
            ]);

            const anilibriaList = anilibriaRes.status === 'fulfilled'
                ? (Array.isArray(anilibriaRes.value.data) ? anilibriaRes.value.data : (anilibriaRes.value.data?.data || []))
                : [];
            const anilibriaFormatted = anilibriaList.map(item => {
                let posterUrl = null;
                if (item.poster?.optimized?.src) posterUrl = `https://anilibria.top${item.poster.optimized.src}`;
                else if (item.poster?.src) posterUrl = `https://anilibria.top${item.poster.src}`;
                return {
                    id: item.id,
                    source: 'anilibria',
                    title: item.name?.main || 'Без названия',
                    titleEn: item.name?.english || '',
                    poster: posterUrl,
                    year: item.year || '',
                    episodesTotal: item.episodes_total || 0,
                    type: item.type?.description || item.type?.value || 'ТВ',
                    synopsis: item.description || '',
                    score: 0
                };
            });

            // AniLibria первые (есть HLS/торренты), дальше дополняем тем, чего там нет
            const combined = [...anilibriaFormatted];
            const isDuplicate = enTitle => {
                const nt = norm(enTitle);
                return nt ? combined.some(a => titlesOverlap(norm(a.titleEn), nt)) : false;
            };

            const anilistItems = anilistRes.status === 'fulfilled'
                ? (anilistRes.value.data?.data?.Page?.media || [])
                : [];
            for (const item of anilistItems) {
                const enTitle = item.title?.english || item.title?.romaji || '';
                if (isDuplicate(enTitle)) continue;
                combined.push({
                    id: item.id,
                    source: 'anilist',
                    title: item.title?.userPreferred || item.title?.romaji || '',
                    titleEn: enTitle,
                    poster: item.coverImage?.large || null,
                    year: item.startDate?.year || '',
                    episodesTotal: item.episodes || 0,
                    type: item.format || 'TV',
                    score: item.averageScore || 0,
                    synopsis: item.description ? item.description.replace(/<[^>]+>/g, '') : ''
                });
            }

            const shikimoriItems = shikimoriRes.status === 'fulfilled' ? (shikimoriRes.value.data || []) : [];
            for (const item of shikimoriItems) {
                const enTitle = item.name || '';
                if (isDuplicate(enTitle)) continue;
                combined.push({
                    id: item.id,
                    source: 'shikimori',
                    title: item.russian || item.name,
                    titleEn: enTitle,
                    poster: item.image?.original ? `https://shikimori.one${item.image.original}` : null,
                    year: item.released_on ? item.released_on.split('-')[0] : (item.aired_on ? item.aired_on.split('-')[0] : ''),
                    episodesTotal: item.episodes || 0,
                    type: item.kind || 'anime',
                    score: item.score || 0,
                    synopsis: ''
                });
            }

            return res.json(combined);

        } else if (source === 'shikimori') {
            const response = await axios.get(`https://shikimori.one/api/animes?search=${encodeURIComponent(q)}&limit=20`, {
                headers: { 'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64)' }
            });
            const list = response.data || [];
            const formatted = list.map(item => ({
                id: item.id,
                source: 'shikimori',
                title: item.russian || item.name,
                titleEn: item.name,
                poster: item.image?.original ? `https://shikimori.one${item.image.original}` : null,
                year: item.released_on ? item.released_on.split('-')[0] : (item.aired_on ? item.aired_on.split('-')[0] : ''),
                episodesTotal: item.episodes || 0,
                type: item.kind || 'anime',
                score: item.score || 0,
                synopsis: ''
            }));
            return res.json(formatted);
        } else if (source === 'nyaa') {
            const response = await axios.get(`https://nyaa.si/?page=rss&q=${encodeURIComponent(q)}`);
            const xmlText = response.data;
            const items = [];
            const itemMatches = xmlText.match(/<item>[\s\S]*?<\/item>/g) || [];
            itemMatches.forEach(itemStr => {
                const titleMatch = itemStr.match(/<title>([\s\S]*?)<\/title>/);
                const linkMatch = itemStr.match(/<link>([\s\S]*?)<\/link>/);
                const magnetMatch = itemStr.match(/<nyaa:infoHash>([\s\S]*?)<\/nyaa:infoHash>/);
                const sizeMatch = itemStr.match(/<nyaa:size>([\s\S]*?)<\/nyaa:size>/);
                const seedersMatch = itemStr.match(/<nyaa:seeders>([\s\S]*?)<\/nyaa:seeders>/);

                if (titleMatch) {
                    const infoHash = magnetMatch ? magnetMatch[1].trim() : '';
                    const magnet = infoHash ? `magnet:?xt=urn:btih:${infoHash}&tr=http://nyaa.tracker.wf:7777/announce` : (linkMatch ? linkMatch[1].trim() : '');
                    items.push({
                        id: infoHash || titleMatch[1],
                        source: 'nyaa',
                        title: titleMatch[1].trim().replace(/<!\[CDATA\[|\]\]>/g, ''),
                        magnet: magnet,
                        size: sizeMatch ? sizeMatch[1].trim() : 'Unknown',
                        seeders: seedersMatch ? seedersMatch[1].trim() : '0'
                    });
                }
            });
            return res.json(items.slice(0, 20));
        }
    } catch (err) {
        console.error('Anime search error:', err.message);
        res.status(500).json({ error: 'Search failed' });
    }
});

// API: Детали аниме и серии (AniLibria)
app.get('/api/anime/details/:id', async (req, res) => {
    try {
        const id = req.params.id;
        const response = await axios.get(`https://anilibria.top/api/v1/anime/releases/${id}`, {
            headers: { 'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64)' }
        });
        const data = response.data;

        let posterUrl = null;
        if (data.poster?.optimized?.src) posterUrl = `https://anilibria.top${data.poster.optimized.src}`;
        else if (data.poster?.src) posterUrl = `https://anilibria.top${data.poster.src}`;

        const episodes = (data.episodes || []).map(ep => ({
            id: ep.id,
            ordinal: ep.ordinal,
            name: ep.name ? `Серия ${ep.ordinal}: ${ep.name}` : `Серия ${ep.ordinal}`,
            hls_1080: ep.hls_1080,
            hls_720: ep.hls_720,
            hls_480: ep.hls_480,
            duration: ep.duration
        }));

        const torrents = (data.torrents || []).map(t => ({
            id: t.id,
            label: t.label || t.filename || 'Торрент',
            quality: t.quality?.description || t.quality?.value || 'WEBRip',
            size: t.size ? (t.size / 1024 / 1024 / 1024).toFixed(2) + ' GB' : 'Неизвестно',
            seeders: t.seeders || 0,
            magnet: t.magnet,
            url: t.url ? `https://anilibria.top${t.url}` : null
        }));

        const genres = (data.genres || []).map(g => g.name || g.name_ru || g);

        res.json({
            id: data.id,
            title: data.name?.main || 'Без названия',
            titleEn: data.name?.english || '',
            poster: posterUrl,
            year: data.year,
            genres: genres,
            synopsis: data.description || '',
            episodesTotal: data.episodes_total || episodes.length,
            episodes,
            torrents
        });
    } catch (err) {
        console.error('Fetch anime details error:', err.message);
        res.status(500).json({ error: 'Failed to fetch release details' });
    }
});

// Готовит папку аниме в библиотеке + info.json + постер. Используется и для
// полного скачивания, и для мгновенного просмотра — оба должны попадать в одно
// и то же место библиотеки.
function prepareAnimeFolder(title, posterUrl, synopsis) {
    const folderName = String(title).replace(/[/\\?%*:|"<>]/g, '').replace(/^\.+/, '').trim();
    const targetDir = folderName ? safePath(folderName) : null;
    if (!targetDir || targetDir === MOVIES_DIR) throw new Error('Invalid title');

    if (!fs.existsSync(targetDir)) fs.mkdirSync(targetDir, { recursive: true });

    const infoData = {
        title: title,
        description: synopsis || '',
        uploader: 'AniLibria (Аниме)'
    };
    fs.writeFileSync(path.join(targetDir, 'info.json'), JSON.stringify(infoData, null, 2));
    fs.writeFileSync(path.join(MOVIES_DIR, `${folderName}.info.json`), JSON.stringify(infoData, null, 2));

    if (isHttpUrl(posterUrl)) {
        axios.get(posterUrl, { responseType: 'arraybuffer' }).then(imgRes => {
            const ext = posterUrl.includes('.webp') ? 'webp' : 'jpg';
            fs.writeFileSync(path.join(targetDir, `poster.${ext}`), Buffer.from(imgRes.data));
            fs.writeFileSync(path.join(MOVIES_DIR, `${folderName}.${ext}`), Buffer.from(imgRes.data));
        }).catch(err => console.error('Failed to download anime poster:', err.message));
    }

    return { folderName, targetDir };
}

// Разбирает номера серий и складывает результат туда, где файлы торрента реально
// окажутся на диске (батч-торренты часто оборачивают файлы в собственную папку
// внутри targetDir) — ничего не переименовываем и не двигаем, только сайдкар.
async function writeEpisodesSidecar(torrent, targetDir) {
    const videoFiles = torrent.files.filter(f => isVideoFile(f.name));
    if (videoFiles.length === 0) return [];

    const groups = new Map();
    for (const file of videoFiles) {
        const dir = path.dirname(path.join(targetDir, file.path));
        if (!groups.has(dir)) groups.set(dir, []);
        groups.get(dir).push(file.name);
    }

    const allParsed = [];
    for (const [dir, fileNames] of groups) {
        try {
            const parsed = await parseEpisodes(fileNames);
            fs.mkdirSync(dir, { recursive: true });
            fs.writeFileSync(path.join(dir, 'episodes.json'), JSON.stringify(parsed, null, 2));
            allParsed.push(...parsed);
        } catch (err) {
            console.error('Failed to parse episodes:', err.message);
        }
    }
    return allParsed;
}

// Стартует (или переиспользует уже идущую) закачку магнет-ссылки аниме, ведёт
// прогресс в activeDownloads как раньше, и резолвит metaPromise списком файлов
// торрента, как только становятся известны метаданные — этим пользуется
// /api/anime/torrent/open, чтобы мгновенно предложить просмотр.
function startAnimeMagnetDownload(magnet, targetDir, title) {
    const downloadId = 'anime_' + Date.now();
    let resolveMeta;
    const metaPromise = new Promise((resolve) => { resolveMeta = resolve; });

    const onTorrentReady = (torrent) => {
        torrent.on('done', () => {
            delete activeDownloads[downloadId];
            broadcastDownloads();
            broadcastMovies();
        });
        torrent.on('error', () => {
            delete activeDownloads[downloadId];
            broadcastDownloads();
        });

        const finish = async () => {
            const parsed = await writeEpisodesSidecar(torrent, targetDir);
            resolveMeta({ torrent, parsed });
        };
        if (torrent.ready) finish();
        else torrent.once('ready', finish);
    };

    // torrentClient.get() в этой версии webtorrent асинхронный (возвращает Promise,
    // который всегда truthy) — использовать его как синхронную проверку "уже
    // добавлен?" нельзя, это и роняло скачивание. add() сам дедуплицирует по
    // infoHash и синхронно возвращает Torrent — используем эту ссылку напрямую.
    const torrent = torrentClient.add(magnet, { path: targetDir }, onTorrentReady);

    const updateInterval = setInterval(() => {
        if (!activeDownloads[downloadId]) {
            clearInterval(updateInterval);
            return;
        }
        // Если сеть на секунду умерла (роутер лёг и т.п.), внутренние структуры
        // webtorrent-торрента могут обнулиться без нормального события 'error' —
        // тогда чтение .progress/.downloadSpeed кидает исключение. Раньше это
        // просто спамило лог каждую секунду, а в UI навсегда зависал последний
        // "живой" процент — тихая ложь вместо честного "скачивание остановилось".
        try {
            activeDownloads[downloadId].progress = (torrent.progress * 100).toFixed(1) + '%';
            activeDownloads[downloadId].speed = (torrent.downloadSpeed / 1024 / 1024).toFixed(1) + ' MB/s';
            broadcastDownloads();
        } catch (err) {
            console.error(`Торрент "${title}" перестал отвечать, останавливаю закачку:`, err.message);
            delete activeDownloads[downloadId];
            clearInterval(updateInterval);
            broadcastDownloads();
        }
    }, 1000);

    activeDownloads[downloadId] = {
        id: downloadId,
        url: magnet,
        title: `Аниме: ${title} (Торрент)`,
        type: 'torrent',
        progress: '0%',
        speed: '0 MB/s',
        process: {
            kill: () => {
                try { torrent.destroy(); } catch (e) {}
                clearInterval(updateInterval);
            }
        }
    };

    broadcastDownloads();
    return { downloadId, metaPromise };
}

// API: Мгновенный просмотр — стартует закачку магнета (в фоне докачивается в
// библиотеку) и ждёт метаданные торрента, чтобы сразу вернуть список файлов с
// разобранными номерами серий, не дожидаясь полной докачки.
app.post('/api/anime/torrent/open', async (req, res) => {
    const { title, posterUrl, synopsis, magnet } = req.body;
    if (!title || !magnet) return res.status(400).json({ error: 'title и magnet обязательны' });
    if (!torrentClient) return res.status(503).json({ error: 'Torrent client not ready' });

    let targetDir;
    try { ({ targetDir } = prepareAnimeFolder(title, posterUrl, synopsis)); }
    catch { return res.status(400).json({ error: 'Invalid title' }); }
    const { downloadId, metaPromise } = startAnimeMagnetDownload(magnet, targetDir, title);

    const timeout = new Promise((resolve) => setTimeout(() => resolve(null), 20000));
    const result = await Promise.race([metaPromise, timeout]);

    if (!result) {
        return res.status(504).json({ error: 'Не удалось получить метаданные торрента (нет пиров?)', downloadId });
    }

    const { torrent, parsed } = result;
    const files = torrent.files.map((f, index) => {
        const info = parsed.find(e => e.fileName === f.name);
        return {
            index,
            name: f.name,
            relativePath: path.relative(MOVIES_DIR, path.join(targetDir, f.path)),
            episode: info?.episode ?? null,
            episodeSource: info?.source ?? null
        };
    });

    res.json({ downloadId, infoHash: torrent.infoHash, files });
});

// API: Запуск скачивания аниме (серии или торрент)
app.post('/api/anime/download', async (req, res) => {
    const { title, posterUrl, synopsis, episodes, magnet, quality } = req.body;
    if (!title) return res.status(400).json({ error: 'Anime title required' });

    let targetDir;
    try { ({ targetDir } = prepareAnimeFolder(title, posterUrl, synopsis)); }
    catch { return res.status(400).json({ error: 'Invalid title' }); }

    if (magnet) {
        if (!torrentClient) return res.status(503).json({ error: 'Torrent client not ready' });
        const { downloadId } = startAnimeMagnetDownload(magnet, targetDir, title);
        return res.json({ status: 'started', downloadId });
    }

    if (episodes && Array.isArray(episodes) && episodes.length > 0) {
        const downloadId = 'anime_ep_' + Date.now();
        const total = episodes.length;

        activeDownloads[downloadId] = {
            id: downloadId,
            url: title,
            title: `Аниме: ${title} (${total} серий)`,
            type: 'hls_batch',
            progress: `0/${total} (0%)`,
            speed: '0 MB/s',
            cancelled: false,
            process: {
                kill: () => {
                    if (activeDownloads[downloadId]) {
                        activeDownloads[downloadId].cancelled = true;
                        if (activeDownloads[downloadId].currentProc) {
                            try { killProcess(activeDownloads[downloadId].currentProc); } catch (e) {}
                        }
                    }
                }
            }
        };
        broadcastDownloads();

        (async () => {
            for (let i = 0; i < episodes.length; i++) {
                if (!activeDownloads[downloadId] || activeDownloads[downloadId].cancelled) break;

                const ep = episodes[i];
                const streamUrl = (quality === '1080p' ? ep.hls_1080 : null) || ep.hls_720 || ep.hls_480 || ep.streamUrl;
                if (!streamUrl) continue;

                const epNumStr = String(ep.ordinal || (i + 1)).padStart(2, '0');
                const epFileName = `Серия ${epNumStr}.mp4`;
                const epOutPath = path.join(targetDir, epFileName);

                activeDownloads[downloadId].title = `${title} - Серия ${epNumStr} (${i + 1}/${total})`;
                broadcastDownloads();

                if (!isHttpUrl(streamUrl)) continue;

                await new Promise((resolve) => {
                    const proc = execFile(YTDLP, ['-o', epOutPath, '--no-playlist', '--', streamUrl], { maxBuffer: 1024 * 1024 * 50 }, (err) => {
                        resolve();
                    });

                    if (activeDownloads[downloadId]) {
                        activeDownloads[downloadId].currentProc = proc;
                    }

                    proc.stdout.on('data', (chunk) => {
                        const text = chunk.toString();
                        const match = text.match(/\[download\]\s+([\d.]+)%\s+.*at\s+([\w./]+)/);
                        if (match && activeDownloads[downloadId]) {
                            const epPct = parseFloat(match[1]);
                            const overallPct = (((i + (epPct / 100)) / total) * 100).toFixed(1);
                            activeDownloads[downloadId].progress = `Серия ${i+1}/${total} (${overallPct}%)`;
                            activeDownloads[downloadId].speed = match[2];
                            if (Math.random() < 0.2) broadcastDownloads();
                        }
                    });
                });
            }

            delete activeDownloads[downloadId];
            broadcastDownloads();
            broadcastMovies();
        })();

        return res.json({ status: 'started', downloadId });
    }

    res.status(400).json({ error: 'No episodes or torrent specified' });
});

// API: Каталог фильмов (YTS API) - kept for legacy
app.get('/api/catalog', async (req, res) => {
    try {
        const response = await axios.get('https://api.allorigins.win/get?url=' + encodeURIComponent('https://yts.mx/api/v2/list_movies.json?sort_by=download_count&limit=30'));
        const data = JSON.parse(response.data.contents);
        res.json(data.data.movies || []);
    } catch (e) {
        res.status(500).json({error: 'Failed to fetch catalog'});
    }
});

// API: Скачивание торрента
app.post('/api/torrent', (req, res) => {
    const { hash, title, cover, synopsis } = req.body;
    if (!torrentClient) return res.status(503).json({ error: 'Torrent client not ready' });
    if (!/^[a-fA-F0-9]{40}$/.test(String(hash))) return res.status(400).json({ error: 'Invalid hash' });
    const magnetURI = `magnet:?xt=urn:btih:${hash}&tr=udp://open.demonii.com:1337/announce&tr=udp://tracker.openbittorrent.com:80&tr=udp://tracker.coppersurfer.tk:6969&tr=udp://glotorrents.pw:6969/announce`;
    
    if (activeDownloads[hash]) return res.json({status: 'already_downloading'});
    
    const downloadId = hash;
    
    const torrent = torrentClient.add(magnetURI, { path: MOVIES_DIR }, (torrent) => {
        torrent.on('metadata', () => {
            const file = torrent.files.find(f => f.name.endsWith('.mp4') || f.name.endsWith('.mkv') || f.name.endsWith('.avi'));
            if (file) {
                const baseName = file.name.substring(0, file.name.lastIndexOf('.'));
                const infoPath = path.join(MOVIES_DIR, `${baseName}.info.json`);
                const posterPath = path.join(MOVIES_DIR, `${baseName}.jpg`);
                
                fs.writeFileSync(infoPath, JSON.stringify({
                    title: title,
                    description: synopsis,
                    uploader: 'Фильмы (Torrents)'
                }));

                if (isHttpUrl(cover)) axios.get(cover, { responseType: 'arraybuffer' }).then(response => {
                    fs.writeFileSync(posterPath, Buffer.from(response.data, 'binary'));
                }).catch(()=>{});
            }
        });
        
        torrent.on('done', () => {
            delete activeDownloads[downloadId];
            broadcastDownloads();
            broadcastMovies();
        });
        
        torrent.on('error', () => {
            delete activeDownloads[downloadId];
            broadcastDownloads();
        });
    });
    
    const updateInterval = setInterval(() => {
        if (!activeDownloads[downloadId]) {
            clearInterval(updateInterval);
            return;
        }
        try {
            activeDownloads[downloadId].progress = (torrent.progress * 100).toFixed(1) + '%';
            activeDownloads[downloadId].speed = (torrent.downloadSpeed / 1024 / 1024).toFixed(1) + ' MB/s';
            broadcastDownloads();
        } catch (err) {
            console.error(`Торрент "${title}" перестал отвечать, останавливаю закачку:`, err.message);
            delete activeDownloads[downloadId];
            clearInterval(updateInterval);
            broadcastDownloads();
        }
    }, 1000);

    activeDownloads[downloadId] = {
        id: downloadId,
        url: magnetURI,
        title: title,
        type: 'torrent',
        progress: '0%',
        speed: '0 MB/s',
        process: { kill: () => {
            try { torrent.destroy(); } catch (e) {}
            clearInterval(updateInterval);
        }}
    };
    
    broadcastDownloads();
    res.json({ status: 'started', downloadId });
});

// API: Steam Link (Cast to Server)
app.post('/api/cast', (req, res) => {
    const { filename, action } = req.body;

    if (action === 'stop' && currentMpvProcess) {
        currentMpvProcess.kill();
        currentMpvProcess = null;
        return res.json({ success: true, message: 'Playback stopped' });
    }

    if (action === 'play' && filename) {
        if (currentMpvProcess) currentMpvProcess.kill();

        const filePath = safePath(filename);
        if (!filePath) return res.status(403).json({ error: 'Forbidden' });
        if (!fs.existsSync(filePath)) return res.status(404).json({ error: 'File not found' });

        const proc = execFile('mpv', ['--fs', '--', filePath], (error) => {
            if (error && !error.killed) console.error(`MPV error: ${error.message}`);
            if (currentMpvProcess === proc) currentMpvProcess = null;
        });
        currentMpvProcess = proc;

        return res.json({ success: true, message: 'Playing on server' });
    }

    res.status(400).json({ error: 'Invalid cast command' });
});

const PORT = 5000;
server.listen(PORT, '0.0.0.0', () => {
    console.log(`Cinema server running on http://0.0.0.0:${PORT}`);
});
