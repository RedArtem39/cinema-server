const express = require('express');
const cors = require('cors');
const fs = require('fs');
const path = require('path');
const { exec } = require('child_process');

const app = express();
app.use(cors());
app.use(express.json());

const MOVIES_DIR = path.join(__dirname, 'movies');
if (!fs.existsSync(MOVIES_DIR)) fs.mkdirSync(MOVIES_DIR);

// API: Получить список фильмов
app.get('/api/movies', (req, res) => {
    fs.readdir(MOVIES_DIR, (err, files) => {
        if (err) return res.status(500).json({ error: 'Failed to read directory' });
        const videos = files.filter(file => file.match(/\.(mp4|mkv|avi|webm)$/i));
        const movieList = videos.map((file, index) => ({
            id: index,
            title: file.replace(/\.[^/.]+$/, ""),
            filename: file,
            poster: `https://picsum.photos/seed/${index + 10}/300/450`
        }));
        res.json(movieList);
    });
});

// API: Стриминг видео
app.get('/api/stream/:filename', (req, res) => {
    const filename = req.params.filename;
    const videoPath = path.join(MOVIES_DIR, filename);
    if (!fs.existsSync(videoPath)) return res.status(404).send('Video not found');

    const stat = fs.statSync(videoPath);
    const fileSize = stat.size;
    const range = req.headers.range;

    if (range) {
        const parts = range.replace(/bytes=/, "").split("-");
        const start = parseInt(parts[0], 10);
        const end = parts[1] ? parseInt(parts[1], 10) : fileSize - 1;
        const chunksize = (end - start) + 1;
        const file = fs.createReadStream(videoPath, { start, end });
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
        fs.createReadStream(videoPath).pipe(res);
    }
});

// API: Получить форматы для скачивания (yt-dlp)
app.post('/api/info', (req, res) => {
    const { url } = req.body;
    if (!url) return res.status(400).json({ error: 'URL required' });

    const ytdlp = process.platform === 'win32' ? 'C:\\Users\\User\\miniconda3\\envs\\mistral-finetune\\Scripts\\yt-dlp.exe' : 'yt-dlp';
    
    // Получаем список форматов в JSON
    exec(`${ytdlp} -j "${url}"`, { maxBuffer: 1024 * 1024 * 10 }, (error, stdout, stderr) => {
        if (error) {
            console.error(stderr);
            return res.status(500).json({ error: 'Failed to fetch info. Is yt-dlp installed?' });
        }
        try {
            const info = JSON.parse(stdout);
            
            // Фильтруем форматы
            const formats = info.formats
                .filter(f => f.vcodec !== 'none' || f.acodec !== 'none')
                .map(f => {
                    let resLabel = 'Audio Only';
                    if (f.height) resLabel = `${f.height}p`;
                    return {
                        format_id: f.format_id,
                        resolution: resLabel,
                        ext: f.ext,
                        fps: f.fps ? `${f.fps}fps` : '',
                        vcodec: f.vcodec !== 'none',
                        acodec: f.acodec !== 'none',
                        filesize: f.filesize ? (f.filesize / 1024 / 1024).toFixed(1) + ' MB' : 'Unknown size'
                    };
                });
                
            // Убираем дубликаты по разрешению
            const uniqueFormats = [];
            const seen = new Set();
            for (let f of formats.reverse()) { 
                if (f.vcodec && !seen.has(f.resolution)) {
                    seen.add(f.resolution);
                    uniqueFormats.push(f);
                }
            }
            uniqueFormats.push({ format_id: 'bestaudio', resolution: 'Audio (MP3)', ext: 'mp3', vcodec: false, acodec: true });

            res.json({ 
                title: info.title, 
                thumbnail: info.thumbnail, 
                formats: uniqueFormats 
            });
        } catch (e) {
            res.status(500).json({ error: 'Failed to parse yt-dlp output' });
        }
    });
});

// Глобальный объект для активных загрузок
const activeDownloads = {};

// API: Скачать видео
app.post('/api/download', (req, res) => {
    const { url, format_id, type, title } = req.body;
    if (!url) return res.status(400).json({ error: 'URL required' });

    const ytdlp = process.platform === 'win32' ? 'C:\\Users\\User\\miniconda3\\envs\\mistral-finetune\\Scripts\\yt-dlp.exe' : 'yt-dlp';
    
    let command = '';
    if (type === 'best') {
        command = `${ytdlp} -f "bestvideo[ext=mp4]+bestaudio[ext=m4a]/best[ext=mp4]/best" -o "${path.join(MOVIES_DIR, '%(title)s.%(ext)s')}" "${url}"`;
    } else if (type === 'audio') {
        command = `${ytdlp} -x --audio-format mp3 -o "${path.join(MOVIES_DIR, '%(title)s.%(ext)s')}" "${url}"`;
    } else if (format_id) {
        command = `${ytdlp} -f "${format_id}+bestaudio/best" --merge-output-format mp4 -o "${path.join(MOVIES_DIR, '%(title)s.%(ext)s')}" "${url}"`;
    }

    const downloadId = Date.now().toString();
    const dlProcess = exec(command, (error, stdout, stderr) => {
        delete activeDownloads[downloadId];
        if (error) console.error(`Download failed: ${stderr}`);
        else console.log(`Download finished: ${stdout}`);
    });
    
    activeDownloads[downloadId] = {
        id: downloadId,
        url: url,
        title: title || 'Неизвестное видео',
        process: dlProcess
    };
    
    res.json({ status: 'started', downloadId });
});

// API: Получить список активных загрузок
app.get('/api/downloads', (req, res) => {
    const list = Object.values(activeDownloads).map(d => ({
        id: d.id,
        title: d.title,
        url: d.url
    }));
    res.json(list);
});

// API: Отменить загрузку
app.post('/api/download/cancel', (req, res) => {
    const { downloadId } = req.body;
    if (activeDownloads[downloadId]) {
        activeDownloads[downloadId].process.kill();
        delete activeDownloads[downloadId];
        return res.json({ success: true });
    }
    res.status(404).json({ error: 'Download not found' });
});

// API: Удаление фильма
app.delete('/api/movies/:filename', (req, res) => {
    const filename = req.params.filename;
    const videoPath = path.join(MOVIES_DIR, filename);
    
    if (fs.existsSync(videoPath)) {
        try {
            fs.unlinkSync(videoPath);
            res.json({ success: true, message: 'Deleted successfully' });
        } catch (e) {
            res.status(500).json({ error: 'Failed to delete file' });
        }
    } else {
        res.status(404).json({ error: 'File not found' });
    }
});

// API: Steam Link (Cast to Host) - Воспроизведение на самом сервере
let currentMpvProcess = null;

app.post('/api/cast', (req, res) => {
    const { filename, action } = req.body;
    
    if (action === 'stop' && currentMpvProcess) {
        currentMpvProcess.kill();
        currentMpvProcess = null;
        return res.json({ status: 'stopped' });
    }
    
    if (action === 'play' && filename) {
        if (currentMpvProcess) currentMpvProcess.kill();
        
        const videoPath = path.join(MOVIES_DIR, filename);
        // Запускаем mpv на полный экран на хосте
        currentMpvProcess = exec(`mpv --fs "${videoPath}"`, (error) => {
            if (error) console.error("mpv closed or error", error);
            currentMpvProcess = null;
        });
        return res.json({ status: 'playing on host' });
    }
    
    res.status(400).json({ error: 'Invalid action' });
});

const PORT = 5000;
app.listen(PORT, '0.0.0.0', () => {
    console.log(`🎬 Cinema Server Backend is running on http://localhost:${PORT}`);
});
