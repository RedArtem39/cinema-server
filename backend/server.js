const express = require('express');
const cors = require('cors');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const os = require('os');
const { exec } = require('child_process');
const http = require('http');
const { Server } = require('socket.io');
const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: '*' } });

let torrentClient = null;
import('webtorrent').then(mod => {
    torrentClient = new mod.default();
}).catch(err => console.error("Failed to load webtorrent", err));

app.use(cors());
app.use(express.json());

const MOVIES_DIR = path.join(__dirname, 'movies');
const PROGRESS_FILE = path.join(__dirname, 'progress.json');
const SHARES_FILE = path.join(__dirname, 'shares.json');

if (!fs.existsSync(MOVIES_DIR)) fs.mkdirSync(MOVIES_DIR);
if (!fs.existsSync(PROGRESS_FILE)) fs.writeFileSync(PROGRESS_FILE, '{}');
if (!fs.existsSync(SHARES_FILE)) fs.writeFileSync(SHARES_FILE, '{}');

let currentMpvProcess = null;
const activeDownloads = {};

// Helper: load progress
function getProgress() {
    try {
        return JSON.parse(fs.readFileSync(PROGRESS_FILE, 'utf8'));
    } catch {
        return {};
    }
}

// Helper: save progress
function saveProgress(data) {
    fs.writeFileSync(PROGRESS_FILE, JSON.stringify(data, null, 2));
}

function getShares() {
    try { return JSON.parse(fs.readFileSync(SHARES_FILE, 'utf8')); } catch { return {}; }
}

function saveShares(data) {
    fs.writeFileSync(SHARES_FILE, JSON.stringify(data, null, 2));
}


// Socket.IO events
io.on('connection', (socket) => {
    console.log('Client connected:', socket.id);
    socket.emit('active_downloads', Object.values(activeDownloads).map(d => ({ id: d.id, title: d.title, url: d.url, progress: d.progress, speed: d.speed })));
    
    // Sync viewing rooms
    socket.on('join_room', (room) => {
        socket.join(room);
        console.log(`Socket ${socket.id} joined room ${room}`);
    });
    socket.on('sync_play', (data) => {
        socket.to(data.room).emit('sync_play', data.time);
    });
    socket.on('sync_pause', (data) => {
        socket.to(data.room).emit('sync_pause', data.time);
    });
    socket.on('sync_seek', (data) => {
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
    const dirPath = path.join(MOVIES_DIR, folder);
    if (!dirPath.startsWith(MOVIES_DIR)) return res.status(403).json({error: 'Forbidden'});
    if (!fs.existsSync(dirPath)) return res.json([]);

    fs.readdir(dirPath, { withFileTypes: true }, (err, files) => {
        if (err) return res.status(500).json({ error: 'Failed to read directory' });

        const items = [];
        const progressData = getProgress();

        files.forEach(dirent => {
            const file = dirent.name;
            if (dirent.isDirectory()) {
                items.push({
                    type: 'folder',
                    id: file,
                    title: file,
                    filename: file,
                    poster: 'folder_icon'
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

                items.push({
                    type: 'video',
                    id: file,
                    title: metadata.title || title,
                    filename: folder ? `${folder}/${file}` : file,
                    poster: coverUrl,
                    synopsis: metadata.description || metadata.synopsis || '',
                    uploader: metadata.uploader || 'YouTube',
                    progress: progressData[folder ? `${folder}/${file}` : file] || { time: 0, duration: 0 }
                });
            }
        });

        res.json(items);
    });
});

app.get('/api/steam/start', (req, res) => {
    exec('DISPLAY=:99 steam &', (err) => {
        if (err) console.error(err);
    });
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
    ips.push({name: 'Radmin VPN', ip: '26.75.184.202'}); ips.push({name: 'Tailscale', ip: '100.105.111.100'}); res.json(ips);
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
    const filePath = path.join(MOVIES_DIR, filename);
    if (!filePath.startsWith(MOVIES_DIR)) return res.status(403).send('Forbidden');
    if (fs.existsSync(filePath)) {
        res.sendFile(filePath);
    } else {
        res.status(404).send('Not found');
    }
});

// API: Сохранить прогресс просмотра
app.post('/api/progress', (req, res) => {
    const { filename, time, duration } = req.body;
    if (!filename) return res.status(400).json({ error: 'Filename required' });
    
    const db = getProgress();
    db[filename] = { time, duration };
    saveProgress(db);
    res.json({ success: true });
});

// API: Поиск по YouTube
app.get('/api/youtube/search', (req, res) => {
    const q = req.query.q;
    if (!q) return res.status(400).json({ error: 'Query required' });

    // Use yt-dlp to search (top 20 results)
    exec(`yt-dlp "ytsearch20:${q.replace(/"/g, '')}" --dump-json --flat-playlist`, { maxBuffer: 1024 * 1024 * 10 }, (err, stdout, stderr) => {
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
    const filename = req.params[0];
    const filePath = path.join(MOVIES_DIR, filename);
    if (!filePath.startsWith(MOVIES_DIR)) return res.status(403).send('Forbidden');

    if (!fs.existsSync(filePath)) return res.status(404).send('File not found');

    const stat = fs.statSync(filePath);
    const fileSize = stat.size;
    const range = req.headers.range;

    if (range) {
        const parts = range.replace(/bytes=/, "").split("-");
        const start = parseInt(parts[0], 10);
        const end = parts[1] ? parseInt(parts[1], 10) : fileSize - 1;
        const chunksize = (end - start) + 1;
        const file = fs.createReadStream(filePath, { start, end });
        const head = {
            'Content-Range': `bytes ${start}-${end}/${fileSize}`,
            'Accept-Ranges': 'bytes',
            'Content-Length': chunksize,
            'Content-Type': 'video/mp4',
        };
        res.writeHead(206, head);
        file.pipe(res);
    } else {
        const head = {
            'Content-Length': fileSize,
            'Content-Type': 'video/mp4',
        };
        res.writeHead(200, head);
        fs.createReadStream(filePath).pipe(res);
    }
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

    const ytdlp = process.platform === 'win32' ? 'C:\\Users\\User\\miniconda3\\envs\\mistral-finetune\\Scripts\\yt-dlp.exe' : 'yt-dlp';
    
    // Проверяем, это плейлист или одиночное видео
    const isPlaylist = targetUrls[0] && targetUrls[0].includes('list=');
    const outTmpl = isPlaylist ? '%(playlist_title)s/%(playlist_index)s - %(title)s.%(ext)s' : '%(title)s.%(ext)s';
    const outputTemplate = path.join(MOVIES_DIR, outTmpl);
    
    const baseFlags = `--write-info-json --write-thumbnail --write-subs --sub-langs ru,en,uk --ignore-errors`;
    
    const urlsString = targetUrls.map(u => `"${u}"`).join(' ');
    
    let command = '';
    if (type === 'best' || !type) {
        command = `${ytdlp} ${baseFlags} -f "bestvideo+bestaudio/best" --merge-output-format mkv -o "${outputTemplate}" ${urlsString}`;
    } else if (type === 'audio') {
        command = `${ytdlp} ${baseFlags} -x --audio-format mp3 -o "${outputTemplate}" ${urlsString}`;
    } else if (format_id) {
        command = `${ytdlp} ${baseFlags} -f "${format_id}+bestaudio/best" --merge-output-format mkv -o "${outputTemplate}" ${urlsString}`;
    }

    const downloadId = Date.now().toString();
    const dlProcess = exec(command, { maxBuffer: 1024 * 1024 * 100 }, (error, stdout, stderr) => {
        delete activeDownloads[downloadId];
        broadcastDownloads();
        broadcastMovies(); // Notify frontend to reload grid!
        if (error) console.error(`Download failed: ${stderr}`);
        else console.log(`Download finished.`);
    });
    
    dlProcess.stdout.on('data', (data) => {
        const text = data.toString();
        // Parse: [download]  45.0% of ~10.00MiB at 1.00MiB/s
        const match = text.match(/\\[download\\]\\s+([\\d.]+)%\\s+.*at\\s+([\\w./]+)/);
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
    
    const targetPath = path.join(MOVIES_DIR, filename);
    if (!targetPath.startsWith(MOVIES_DIR)) return res.status(403).send('Forbidden');

    if (fs.existsSync(targetPath)) {
        const stats = fs.statSync(targetPath);
        if (stats.isDirectory()) {
            fs.rmSync(targetPath, { recursive: true, force: true });
            broadcastMovies();
            return res.json({ success: true });
        }
    }

    const baseName = filename.substring(0, filename.lastIndexOf('.'));
    const dirPath = path.dirname(targetPath);
    const baseNameOnly = path.basename(baseName);
    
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
        activeDownloads[downloadId].process.kill();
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

    const ytdlp = process.platform === 'win32' ? 'C:\\Users\\User\\miniconda3\\envs\\mistral-finetune\\Scripts\\yt-dlp.exe' : 'yt-dlp';
    
    // Используем -I 1:1 чтобы парсер не завис на огромных плейлистах, а взял только первое видео
    const command = `${ytdlp} -j -I 1:1 "${url}"`;

    exec(command, { maxBuffer: 1024 * 1024 * 10 }, (error, stdout, stderr) => {
        if (error && stdout.trim() === '') return res.status(500).json({ error: 'Failed to fetch info' });
        try {
            const info = JSON.parse(stdout.trim());
            const formats = info.formats || [];
            
            let displayTitle = info.title;
            if (info.playlist_count) {
                displayTitle = `📺 Плейлист: ${info.playlist_title || info.playlist} (${info.playlist_count} видео)`;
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
    const magnetURI = `magnet:?xt=urn:btih:${hash}&tr=udp://open.demonii.com:1337/announce&tr=udp://tracker.openbittorrent.com:80&tr=udp://tracker.coppersurfer.tk:6969&tr=udp://glotorrents.pw:6969/announce`;
    
    if (activeDownloads[hash]) return res.json({status: 'already_downloading'});
    
    const downloadId = hash;
    
    torrentClient.add(magnetURI, { path: MOVIES_DIR }, (torrent) => {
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

                axios.get(cover, { responseType: 'arraybuffer' }).then(response => {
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
        const t = torrentClient.get(magnetURI);
        if (t && activeDownloads[downloadId]) {
            activeDownloads[downloadId].progress = (t.progress * 100).toFixed(1) + '%';
            activeDownloads[downloadId].speed = (t.downloadSpeed / 1024 / 1024).toFixed(1) + ' MB/s';
            broadcastDownloads();
        } else {
            clearInterval(updateInterval);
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
            const t = torrentClient.get(magnetURI);
            if (t) t.destroy();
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

        const filePath = path.join(MOVIES_DIR, filename);
        if (!fs.existsSync(filePath)) return res.status(404).json({ error: 'File not found' });

        const command = process.platform === 'win32' 
            ? `start "" mpv --fs "${filePath}"` 
            : `mpv --fs "${filePath}"`;

        currentMpvProcess = exec(command, (error) => {
            if (error) console.error(`MPV error: ${error.message}`);
            currentMpvProcess = null;
        });

        return res.json({ success: true, message: 'Playing on server' });
    }

    res.status(400).json({ error: 'Invalid cast command' });
});

const PORT = 5000;
server.listen(PORT, '0.0.0.0', () => {
    console.log(`Cinema server running on http://0.0.0.0:${PORT}`);
});
