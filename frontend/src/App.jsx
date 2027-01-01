import { useState, useEffect, useRef } from 'react';
import { Play, X, Film, DownloadCloud, Volume2, VolumeX, Maximize, Pause, FastForward, Rewind, Tv, Trash2, Sparkles, CheckCircle, Search, Subtitles, Minimize2, Settings, Folder, ArrowLeft, Share2, Link, Copy, HardDrive, Users, Repeat, ListMusic, Headphones } from 'lucide-react';
import { io } from 'socket.io-client';
import './index.css';

const API_BASE = `http://${window.location.hostname}:5000/api`;
const SOCKET_URL = `http://${window.location.hostname}:5000`;

function formatTime(seconds) {
  if (isNaN(seconds)) return '00:00';
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${m}:${s < 10 ? '0' : ''}${s}`;
}

export default function App() {
  const [movies, setMovies] = useState([]);
  const [loading, setLoading] = useState(true);
  const [activeMovie, setActiveMovie] = useState(null);
  const [isPlayerMinimized, setIsPlayerMinimized] = useState(false);
  const [currentPlaylist, setCurrentPlaylist] = useState([]);
  const [hoveredPoster, setHoveredPoster] = useState(null);
  // playerMode: 'queue' | 'audio'
  const [playerMode, setPlayerMode] = useState('queue');
  const [audioRepeat, setAudioRepeat] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [activeTab, setActiveTab] = useState('library');
  const [showSettings, setShowSettings] = useState(false);
  const [currentFolder, setCurrentFolder] = useState('');

  // Game state
  const socketRef = useRef(null);
  const [gameScreen, setGameScreen] = useState('');
  const [isGameActive, setIsGameActive] = useState(false);

  // Downloader state
  const [showDownloader, setShowDownloader] = useState(false);
  const [downloaderTab, setDownloaderTab] = useState('direct'); // 'direct' or 'youtube'
  const [ytSearchQuery, setYtSearchQuery] = useState('');
  const [ytResults, setYtResults] = useState([]);
  const [ytSearching, setYtSearching] = useState(false);
  const [ytSelected, setYtSelected] = useState(new Set());
  const [dlUrl, setDlUrl] = useState('');
  const [dlInfo, setDlInfo] = useState(null);
  const [fetchingInfo, setFetchingInfo] = useState(false);
  const [activeDownloads, setActiveDownloads] = useState([]);

  // Anime Downloader State
  const [animeSearchQuery, setAnimeSearchQuery] = useState('');
  const [animeSource, setAnimeSource] = useState('anilibria');
  const [animeResults, setAnimeResults] = useState([]);
  const [animeSearching, setAnimeSearching] = useState(false);
  const [selectedAnime, setSelectedAnime] = useState(null);
  const [animeDetail, setAnimeDetail] = useState(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [selectedEpisodes, setSelectedEpisodes] = useState(new Set());
  const [animeQuality, setAnimeQuality] = useState('1080p');
  const [animeModalTab, setAnimeModalTab] = useState('episodes');
  const [openingTorrent, setOpeningTorrent] = useState(false);
  const [torrentFilePicker, setTorrentFilePicker] = useState(null); // { infoHash, title, files }

  const searchAnime = async () => {
    if (!animeSearchQuery.trim()) return;
    setAnimeSearching(true);
    setAnimeResults([]);
    try {
      const res = await fetch(`${API_BASE}/anime/search?q=${encodeURIComponent(animeSearchQuery)}&source=${animeSource}`);
      const data = await res.json();
      setAnimeResults(Array.isArray(data) ? data : []);
    } catch (e) {
      console.error(e);
      alert('Ошибка при поиске аниме');
    } finally {
      setAnimeSearching(false);
    }
  };

  const openAnimeDetail = async (item) => {
    setSelectedAnime(item);
    setAnimeDetail(null);
    setSelectedEpisodes(new Set());
    setAnimeModalTab('episodes');

    setLoadingDetail(true);
    const searchTitle = item.titleEn || item.title;
    const norm = s => (s || '').toLowerCase().replace(/[^a-z0-9]/g, '');

    try {
      let anilibriaId = item.source === 'anilibria' ? item.id : null;

      if (anilibriaId == null) {
        // AniList/Shikimori — это только каталоги без видео, ищем тот же тайтл на AniLibria
        const target = norm(searchTitle);
        const res = await fetch(`${API_BASE}/anime/search?q=${encodeURIComponent(searchTitle)}&source=anilibria`);
        const results = await res.json();
        const match = (Array.isArray(results) ? results : []).find(r => {
          if (r.source !== 'anilibria') return false;
          const rt = norm(r.titleEn);
          return rt && target && (rt === target || rt.includes(target) || target.includes(rt));
        });
        if (match) anilibriaId = match.id;
      }

      if (anilibriaId != null) {
        const detailRes = await fetch(`${API_BASE}/anime/details/${anilibriaId}`);
        const data = await detailRes.json();
        const hasContent = (data.episodes?.length > 0) || (data.torrents?.length > 0);
        if (hasContent) {
          setAnimeDetail(data);
          if (data.episodes?.length > 0) {
            setSelectedEpisodes(new Set(data.episodes.map(ep => ep.id)));
          }
          return;
        }
        // Тайтл анонсирован на AniLibria, но серий/торрентов ещё не залили — идём на Nyaa
      }

      const nyaaRes = await fetch(`${API_BASE}/anime/search?q=${encodeURIComponent(searchTitle)}&source=nyaa`);
      const nyaaResults = await nyaaRes.json();
      if (Array.isArray(nyaaResults) && nyaaResults.length > 0) {
        const torrents = nyaaResults.map(t => ({
          id: t.id,
          label: t.title,
          quality: (t.title.match(/2160p|1080p|720p|480p/i) || [])[0] || 'N/A',
          size: t.size,
          seeders: t.seeders,
          magnet: t.magnet
        }));
        setAnimeDetail({ title: item.title, poster: item.poster, synopsis: item.synopsis, year: item.year, episodes: [], torrents });
        setAnimeModalTab('torrents');
      }
    } catch (e) {
      console.error(e);
    } finally {
      setLoadingDetail(false);
    }
  };

  const handleDownloadSelectedEpisodes = async () => {
    if (!animeDetail || selectedEpisodes.size === 0) return;
    const epsToDownload = animeDetail.episodes.filter(ep => selectedEpisodes.has(ep.id));
    try {
      await fetch(`${API_BASE}/anime/download`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: animeDetail.title,
          posterUrl: animeDetail.poster,
          synopsis: animeDetail.synopsis,
          episodes: epsToDownload,
          quality: animeQuality
        })
      });
      alert(`Загрузка ${epsToDownload.length} серий началась! Следите за прогрессом в Загрузках.`);
      setSelectedAnime(null);
    } catch (e) {
      alert('Ошибка при отправке запроса на скачивание');
    }
  };

  const handleDownloadAnimeTorrent = async (torrent) => {
    if (!selectedAnime) return;
    const targetMagnet = torrent?.magnet || selectedAnime.magnet;
    if (!targetMagnet) return;
    try {
      await fetch(`${API_BASE}/anime/download`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: torrent?.label ? `${animeDetail?.title || selectedAnime.title} [${torrent.quality}]` : selectedAnime.title,
          posterUrl: animeDetail?.poster || selectedAnime.poster,
          synopsis: animeDetail?.synopsis || selectedAnime.synopsis,
          magnet: targetMagnet
        })
      });
      alert('Торрент аниме добавлен в загрузки!');
      setSelectedAnime(null);
    } catch (e) {
      alert('Ошибка при скачивании торрента');
    }
  };

  const playTorrentFile = (infoHash, title, file) => {
    setActiveMovie({
      title: file.episode != null ? `${title} — Серия ${file.episode}` : `${title} — ${file.name}`,
      filename: file.relativePath,
      streamUrl: `${API_BASE}/torrent/stream/${infoHash}/${file.index}`
    });
    setTorrentFilePicker(null);
    setSelectedAnime(null);
  };

  const handleWatchNowTorrent = async (torrent) => {
    if (!selectedAnime) return;
    const targetMagnet = torrent?.magnet || selectedAnime.magnet;
    if (!targetMagnet) return;
    const title = torrent?.label ? `${animeDetail?.title || selectedAnime.title} [${torrent.quality}]` : selectedAnime.title;

    setOpeningTorrent(true);
    try {
      const res = await fetch(`${API_BASE}/anime/torrent/open`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title,
          posterUrl: animeDetail?.poster || selectedAnime.poster,
          synopsis: animeDetail?.synopsis || selectedAnime.synopsis,
          magnet: targetMagnet
        })
      });
      const data = await res.json();
      if (!res.ok) {
        alert(data.error || 'Не удалось получить метаданные торрента (нет пиров?)');
        return;
      }
      const videoFiles = data.files.filter(f => /\.(mp4|mkv|avi|webm)$/i.test(f.name));
      if (videoFiles.length === 0) {
        alert('В торренте не найдено видеофайлов');
        return;
      }
      if (videoFiles.length === 1) {
        playTorrentFile(data.infoHash, animeDetail?.title || selectedAnime.title, videoFiles[0]);
      } else {
        setTorrentFilePicker({ infoHash: data.infoHash, title: animeDetail?.title || selectedAnime.title, files: videoFiles });
      }
    } catch (e) {
      alert('Ошибка при запуске просмотра торрента');
    } finally {
      setOpeningTorrent(false);
    }
  };

  // Mouse spotlight
  const [mousePos, setMousePos] = useState({ x: 50, y: 50 });

  useEffect(() => {
    const handleMouseMove = (e) => {
      setMousePos({
        x: (e.clientX / window.innerWidth) * 100,
        y: (e.clientY / window.innerHeight) * 100
      });
    };
    window.addEventListener('mousemove', handleMouseMove);
    return () => window.removeEventListener('mousemove', handleMouseMove);
  }, []);
  const [shareModal, setShareModal] = useState({ show: false, target: null, title: '' });
  const [serverIps, setServerIps] = useState([]);
  const [generatedLinks, setGeneratedLinks] = useState([]);
  const openShareModal = async (e, filename, title, isFolder = false) => {
    e.stopPropagation();
    const targetPath = currentFolder ? `${currentFolder}/${filename}` : filename;
    setShareModal({ show: true, target: targetPath, title: title });
    try {
      const res = await fetch(`${API_BASE}/ips`);
      const ips = await res.json();
      setServerIps(ips);
    } catch (e) {
      console.error(e);
    }
    setGeneratedLinks([]);
  };

  const generateShareLink = async (type) => {
    try {
      const res = await fetch(`${API_BASE}/share`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ target: shareModal.target, type })
      });
      const data = await res.json();
      const currentPort = window.location.port || '80';
      const protocol = window.location.protocol;
      const links = serverIps.map(ipInfo => ({
        name: ipInfo.name,
        url: `${protocol}//${ipInfo.ip}:${currentPort}/?share=${data.token}`
      }));
      setGeneratedLinks(links);
    } catch(e) {
      alert('Error generating share link');
    }
  };
  
  const [guestMode, setGuestMode] = useState(false);
  const [guestToken, setGuestToken] = useState(null);
  const [guestSync, setGuestSync] = useState(false);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const token = params.get('share');
    if (token) {
       setGuestMode(true);
       setGuestToken(token);
       fetch(`${API_BASE}/share/${token}`)
         .then(res => res.json())
         .then(data => {
            if (data.error) return alert('Link is invalid or expired');
            if (data.type === 'sync') setGuestSync(true);
            if (data.target.includes('.')) {
               setActiveMovie({ filename: data.target, title: data.target.split('/').pop().replace(/\.[^/.]+$/, "") });
            } else {
               setCurrentFolder(data.target);
               fetchMovies(data.target);
            }
         });
    } else {
       fetchMovies();
    }
    
    // Connect to WebSocket for instant updates
    const socket = io(SOCKET_URL);
    socketRef.current = socket;
    
    socket.on('active_downloads', (downloads) => {
      setActiveDownloads(downloads);
    });

    socket.on('movies_updated', () => {
      fetchMovies(currentFolder);
    });

    // смотрят с телефона или другой вкладки — полоски в библиотеке двигаются сразу
    socket.on('progress_updated', ({ filename, progress }) => {
      setMovies(list => list.map(m => m.filename === filename ? { ...m, progress } : m));
    });

    socket.on('game_state', (state) => {
      const canvas = document.getElementById('gameCanvas');
      if (!canvas) return;
      const ctx = canvas.getContext('2d');
      
      // Clear background
      ctx.fillStyle = '#111';
      ctx.fillRect(0, 0, 800, 480);
      
      const W = 80; const H = 24;
      const TILE_W = 800 / W; const TILE_H = 480 / H;
      
      // Draw grid
      ctx.strokeStyle = '#222';
      ctx.lineWidth = 1;
      for(let x=0; x<=W; x++) { ctx.beginPath(); ctx.moveTo(x*TILE_W, 0); ctx.lineTo(x*TILE_W, 480); ctx.stroke(); }
      for(let y=0; y<=H; y++) { ctx.beginPath(); ctx.moveTo(0, y*TILE_H); ctx.lineTo(800, y*TILE_H); ctx.stroke(); }

      // Particles (Blood)
      for (let p of state.particles) {
        ctx.fillStyle = `rgba(255, 0, 0, ${p.life})`;
        ctx.fillRect(p.x * TILE_W - 4, p.y * TILE_H - 4, 8, 8);
      }
      
      // Draw Player (Doomguy)
      if (state.p.hp > 0) {
        ctx.fillStyle = '#4CAF50'; // Green armor
        ctx.beginPath();
        ctx.arc(state.p.x * TILE_W, state.p.y * TILE_H, 10, 0, Math.PI*2);
        ctx.fill();
        
        // Gun barrel
        ctx.strokeStyle = '#999';
        ctx.lineWidth = 4;
        ctx.beginPath();
        ctx.moveTo(state.p.x * TILE_W, state.p.y * TILE_H);
        let dx = state.p.dirX || 0; let dy = state.p.dirY || -1;
        if (dx === 0 && dy === 0) dy = -1;
        ctx.lineTo(state.p.x * TILE_W + dx*18, state.p.y * TILE_H + dy*18);
        ctx.stroke();
      }
      
      // Draw Enemies
      for (let e of state.enemies) {
        if (e.type === 'Z') ctx.fillStyle = '#8B0000'; // Dark Red Zombie
        else if (e.type === 'I') ctx.fillStyle = '#FF4500'; // Orange Imp
        else ctx.fillStyle = '#FF1493'; // Pink Cacodemon
        
        ctx.beginPath();
        ctx.arc(e.x * TILE_W, e.y * TILE_H, e.type === 'C' ? 14 : 10, 0, Math.PI*2);
        ctx.fill();
        
        // Enemy eyes
        ctx.fillStyle = '#FF0';
        ctx.fillRect(e.x * TILE_W - 4, e.y * TILE_H - 4, 3, 3);
        ctx.fillRect(e.x * TILE_W + 1, e.y * TILE_H - 4, 3, 3);
      }
      
      // Draw Bullets
      ctx.fillStyle = '#FFFF00';
      for (let b of state.bullets) {
        ctx.beginPath();
        ctx.arc(b.x * TILE_W, b.y * TILE_H, 3, 0, Math.PI*2);
        ctx.fill();
      }
      
      // UI / HUD
      ctx.fillStyle = '#FFF';
      ctx.font = 'bold 18px "Courier New"';
      if (state.p.hp > 0) {
        ctx.fillText(`ЗДОРОВЬЕ: ${state.p.hp}%   ОЧКИ: ${state.p.score}`, 10, 25);
        ctx.fillText(`ОРУЖИЕ: ${state.p.weapon === 'chainsaw' ? 'Бензопила' : 'Дробовик'}`, 10, 50);
        ctx.font = '14px "Courier New"';
        ctx.fillStyle = '#888';
        ctx.fillText(`Управление: WASD + ЛКМ`, 540, 25);
        ctx.fillText(`[1] Бензопила  [2] Дробовик`, 540, 50);
      } else {
        ctx.fillStyle = 'rgba(0, 0, 0, 0.7)';
        ctx.fillRect(0, 0, 800, 480);
        ctx.fillStyle = '#F00';
        ctx.font = 'bold 48px "Courier New"';
        ctx.textAlign = 'center';
        ctx.fillText('ВЫ МЕРТВЫ', 400, 220);
        ctx.fillStyle = '#FFF';
        ctx.font = 'bold 24px "Courier New"';
        ctx.fillText(`Итоговый счет: ${state.p.score}`, 400, 260);
        ctx.fillText('Нажмите [R] чтобы начать заново', 400, 300);
        ctx.textAlign = 'left';
      }
    });

    return () => socket.disconnect();
  }, [activeTab, currentFolder]);

  const fetchMovies = async (folder = currentFolder) => {
    try {
      const res = await fetch(`${API_BASE}/movies?folder=${encodeURIComponent(folder)}`);
      if (!res.ok) throw new Error('Failed to fetch movies');
      const data = await res.json();
      setMovies(data);
    } catch (err) {
      console.error(err);
    } finally {
      setLoading(false);
    }
  };

  const downloadTorrent = async (hash, title) => {
    try {
      await fetch(`${API_BASE}/torrent`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          hash: hash,
          title: title || 'Загрузка торрента',
          cover: `https://via.placeholder.com/300x450?text=Загрузка`,
          synopsis: 'Скачано по Magnet-ссылке.'
        })
      });
      alert('Торрент добавлен! Вы можете следить за процессом в Менеджере загрузок.');
    } catch (e) {
      alert('Ошибка при добавлении торрента');
    }
  };

  const startGame = () => {
    setIsGameActive(true);
    socketRef.current.emit('start_game');
  };

  useEffect(() => {
    if (!isGameActive) return;

    const pressedKeys = new Set();

    const handleKeyDown = (e) => {
      let key = null;
      if (e.code === 'KeyW' || e.key === 'ц' || e.key === 'Ц') key = 'w';
      if (e.code === 'KeyA' || e.key === 'ф' || e.key === 'Ф') key = 'a';
      if (e.code === 'KeyS' || e.key === 'ы' || e.key === 'Ы') key = 's';
      if (e.code === 'KeyD' || e.key === 'в' || e.key === 'В') key = 'd';
      if (e.code === 'Space') key = 'space';
      if (e.code === 'Digit1') key = '1';
      if (e.code === 'Digit2') key = '2';
      if (e.code === 'KeyR' || e.key === 'к' || e.key === 'К') key = 'r';

      if (key && !pressedKeys.has(key)) {
        pressedKeys.add(key);
        if (key === 'space') e.preventDefault();
        socketRef.current.emit('game_input', { type: 'keydown', key });
      }
    };

    const handleKeyUp = (e) => {
      let key = null;
      if (e.code === 'KeyW' || e.key === 'ц' || e.key === 'Ц') key = 'w';
      if (e.code === 'KeyA' || e.key === 'ф' || e.key === 'Ф') key = 'a';
      if (e.code === 'KeyS' || e.key === 'ы' || e.key === 'Ы') key = 's';
      if (e.code === 'KeyD' || e.key === 'в' || e.key === 'В') key = 'd';
      if (e.code === 'Space') key = 'space';
      if (e.code === 'Digit1') key = '1';
      if (e.code === 'Digit2') key = '2';
      if (e.code === 'KeyR' || e.key === 'к' || e.key === 'К') key = 'r';

      if (key) {
        pressedKeys.delete(key);
        socketRef.current.emit('game_input', { type: 'keyup', key });
      }
    };

    const handleMouseMove = (e) => {
      const canvas = document.getElementById('gameCanvas');
      if (!canvas) return;
      const rect = canvas.getBoundingClientRect();
      const mouseX = e.clientX - rect.left;
      const mouseY = e.clientY - rect.top;
      socketRef.current.emit('game_mouse', { x: mouseX, y: mouseY });
    };

    const handleMouseDown = (e) => {
      if (e.button === 0) { // Left click
        if (!pressedKeys.has('space')) {
          pressedKeys.add('space');
          socketRef.current.emit('game_input', { type: 'keydown', key: 'space' });
        }
      }
    };

    const handleMouseUp = (e) => {
      if (e.button === 0) {
        pressedKeys.delete('space');
        socketRef.current.emit('game_input', { type: 'keyup', key: 'space' });
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup', handleKeyUp);
    window.addEventListener('mousemove', handleMouseMove);
    window.addEventListener('mousedown', handleMouseDown);
    window.addEventListener('mouseup', handleMouseUp);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mousedown', handleMouseDown);
      window.removeEventListener('mouseup', handleMouseUp);
    };
  }, [isGameActive]);



  const handleDelete = async (e, filename, isFolder = false) => {
    e.stopPropagation();
    if (!window.confirm(isFolder ? 'Точно удалить эту папку со всем содержимым?' : 'Точно удалить это видео?')) return;
    try {
      const targetPath = currentFolder ? `${currentFolder}/${filename}` : filename;
      const res = await fetch(`${API_BASE}/movies/${encodeURIComponent(targetPath)}`, { method: 'DELETE' });
      if (res.ok) {
        if (hoveredPoster && hoveredPoster.includes(filename)) setHoveredPoster(null);
        fetchMovies(currentFolder);
      } else {
        alert('Не удалось удалить файл');
      }
    } catch (err) {
      alert('Ошибка при удалении');
    }
  };

  const handleFetchFormats = async () => {
    if (!dlUrl) return;
    
    const urls = dlUrl.split(/[\s,]+/).filter(u => u.trim() !== '');
    
    if (urls.length > 1) {
      // Массовая загрузка (Bulk Download)
      setFetchingInfo(true);
      try {
        await fetch(`${API_BASE}/download`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ urls: urls, type: 'best' })
        });
        setShowDownloader(false);
        setDlUrl('');
        alert('Массовая загрузка запущена! Видео будут скачаны в максимальном качестве.');
      } catch (e) {
        alert('Ошибка при запуске массовой загрузки');
      } finally {
        setFetchingInfo(false);
      }
      return;
    }

    // Режим одной ссылки
    setFetchingInfo(true);
    setDlInfo(null);
    try {
      const res = await fetch(`${API_BASE}/info`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: urls[0] })
      });
      const data = await res.json();
      if (res.ok) setDlInfo(data);
      else alert(data.error);
    } catch (e) {
      alert('Ошибка соединения с сервером');
    } finally {
      setFetchingInfo(false);
    }
  };

  const handleDownload = async (type, format_id = null) => {
    try {
      await fetch(`${API_BASE}/download`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: dlUrl, type, format_id, title: dlInfo?.title })
      });
      setShowDownloader(false);
      setDlInfo(null);
      setDlUrl('');
    } catch (e) {
      alert('Ошибка при запуске скачивания');
    }
  };

  const searchYouTube = async () => {
    if (!ytSearchQuery) return;
    setYtSearching(true);
    setYtResults([]);
    try {
      const res = await fetch(`${API_BASE}/youtube/search?q=${encodeURIComponent(ytSearchQuery)}`);
      const data = await res.json();
      setYtResults(data);
    } catch (e) {
      console.error(e);
    } finally {
      setYtSearching(false);
    }
  };

  const handleYtDownloadSelected = async () => {
    if (ytSelected.size === 0) return;
    try {
      const urls = Array.from(ytSelected).join('\\n');
      await fetch(`${API_BASE}/download`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          urls: urls.split('\\n'),
          type: 'best'
        })
      });
      alert('Загрузка всех выбранных видео началась!');
      setYtSelected(new Set());
      setDownloaderTab('direct'); // switch back
    } catch (e) {
      alert('Ошибка при пакетной загрузке');
    }
  };

  const cancelDownload = async (downloadId) => {
    try {
      await fetch(`${API_BASE}/download/cancel`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ downloadId })
      });
    } catch (e) {
      alert('Ошибка при отмене загрузки');
    }
  };

  // Smart Search & Grouping Logic
  const filteredMovies = movies.filter(movie => {
    if (!searchQuery) return true;
    const q = searchQuery.toLowerCase();
    return (
      movie.title.toLowerCase().includes(q) ||
      (movie.uploader && movie.uploader.toLowerCase().includes(q)) ||
      (movie.description && movie.description.toLowerCase().includes(q))
    );
  });

  const groupedMovies = filteredMovies.reduce((groups, movie) => {
    const category = movie.uploader || 'Разное';
    if (!groups[category]) groups[category] = [];
    groups[category].push(movie);
    return groups;
  }, {});

  const handlePlayMovie = (movie, playlist) => {
    // Only pass videos to the playlist, ignore folders
    const videoPlaylist = playlist.filter(m => m.type !== 'folder');
    setCurrentPlaylist(videoPlaylist);
    setActiveMovie(movie);
  };

  const handleNextMovie = () => {
    if (!activeMovie || currentPlaylist.length === 0) return;
    const currentIndex = currentPlaylist.findIndex(m => m.filename === activeMovie.filename);
    if (currentIndex >= 0 && currentIndex < currentPlaylist.length - 1) {
      setActiveMovie(currentPlaylist[currentIndex + 1]);
    } else {
      setActiveMovie(null);
    }
  };

  const featuredMovie = (movies.length > 0 && movies.filter(m => m.type !== 'folder').length > 0) 
    ? movies.filter(m => m.type !== 'folder').pop() 
    : null;

  const handleBackFolder = () => {
    if (!currentFolder) return;
    const parts = currentFolder.split('/');
    parts.pop();
    const parentFolder = parts.join('/');
    setCurrentFolder(parentFolder);
  };

  if (guestMode) {
    if (activeMovie) {
      return (
        <div style={{width: '100vw', height: '100dvh', background: '#000'}}>
          <CustomVideoPlayer 
             movie={activeMovie} 
             onClose={() => setActiveMovie(null)} 
             isMinimized={false}
             syncMode={guestSync}
             syncRoom={guestToken}
             socket={socketRef.current}
          />
        </div>
      );
    }

    return (
      <div style={{minHeight: '100dvh', width: '100vw', background: '#0f0f0f', color: '#fff', position: 'relative', overflow: 'hidden', fontFamily: 'sans-serif'}}>
        {/* Dynamic Fullscreen Background */}
        <div id="ps5-bg" style={{
          position: 'absolute', inset: -50, 
          backgroundImage: movies.length > 0 && movies[0].poster ? `url(${movies[0].poster})` : 'none', 
          backgroundSize: 'cover', backgroundPosition: 'center',
          filter: 'brightness(0.55) blur(20px)',
          transition: 'background-image 0.5s ease-out',
          zIndex: 0
        }} />
        {/* Gradients to darken edges for readability */}
        <div style={{position: 'absolute', inset: 0, background: 'linear-gradient(to bottom, rgba(0,0,0,0.6) 0%, rgba(0,0,0,0.1) 40%, rgba(0,0,0,0.95) 100%)', zIndex: 1}} />

        {/* Main Content Layer */}
        <div className="ps5-layout-container" style={{position: 'relative', zIndex: 2, display: 'flex', flexDirection: 'column', height: '100vh', padding: '40px 60px'}}>
          
          {/* PS5 Nav */}
          <div style={{display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '40px'}}>
            <div style={{display: 'flex', gap: '32px', fontSize: '18px', fontWeight: 600}}>
               <span style={{color: '#fff', borderBottom: '3px solid #fff', paddingBottom: '6px', cursor: 'default'}}>Watch Party</span>
               <span style={{color: 'rgba(255,255,255,0.5)', paddingBottom: '6px', cursor: 'default'}}>Медиа</span>
            </div>
            {guestSync && (
              <div style={{display: 'flex', alignItems: 'center', gap: '8px', padding: '8px 16px', background: 'rgba(255,255,255,0.1)', backdropFilter: 'blur(12px)', borderRadius: '9999px'}}>
                <div style={{width: '10px', height: '10px', background: '#fff', borderRadius: '50%', boxShadow: '0 0 10px rgba(255,255,255,0.8)'}}></div>
                <span style={{fontSize: '14px', fontWeight: 600, color: '#fff', letterSpacing: '0.5px'}}>Синхронизация</span>
              </div>
            )}
          </div>

          {/* PS5 Carousel (Horizontal Row) */}
          <div style={{display: 'flex', gap: '24px', overflowX: 'auto', paddingTop: '20px', paddingBottom: '40px', paddingLeft: '4px', paddingRight: '4px', marginTop: '-20px', marginLeft: '-4px', msOverflowStyle: 'none', scrollbarWidth: 'none'}} className="no-scrollbar ps5-carousel-container">
             {movies.map((movie, index) => (
                <div key={movie.id} className="ps5-card"
                     onClick={() => handlePlayMovie(movie, movies)}
                     onMouseEnter={() => {
                       if (movie.poster) {
                         const bg = document.getElementById('ps5-bg');
                         if (bg) bg.style.backgroundImage = `url(${movie.poster})`;
                       }
                       const titleEl = document.getElementById('ps5-title');
                       if (titleEl) titleEl.innerText = movie.title;
                     }}
                     style={{
                       width: '220px', minWidth: '220px', height: '330px', 
                       borderRadius: '24px', overflow: 'hidden', cursor: 'pointer',
                       border: '4px solid transparent', transition: 'all 0.2s cubic-bezier(0.2, 0, 0, 1)',
                       background: '#1a1a1a', outline: 'none'
                     }}
                     onMouseOver={e => { 
                       e.currentTarget.style.border = '4px solid #fff'; 
                       e.currentTarget.style.transform = 'translateY(-10px)'; 
                       e.currentTarget.style.boxShadow = '0 20px 40px rgba(0,0,0,0.6)';
                     }}
                     onMouseOut={e => { 
                       e.currentTarget.style.border = '4px solid transparent'; 
                       e.currentTarget.style.transform = 'translateY(0)'; 
                       e.currentTarget.style.boxShadow = 'none';
                     }}
                >
                   {movie.poster ? (
                     <img src={movie.poster} style={{width: '100%', height: '100%', objectFit: 'cover', display: 'block'}} alt={movie.title} />
                   ) : (
                     <div style={{width: '100%', height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', background: '#222'}}><Film size={32} color="#666" /></div>
                   )}
                </div>
             ))}
          </div>

          {/* Movie Details (Bottom Left) */}
          <div style={{marginTop: 'auto', paddingBottom: '20px', maxWidth: '800px'}}>
             {movies.length > 0 && <img src={movies[0].poster || ''} style={{display:'none'}} alt="preload" />}
             <h1 id="ps5-title" style={{fontSize: '52px', fontWeight: 600, margin: '0 0 24px 0', lineHeight: 1.1, textShadow: '0 4px 12px rgba(0,0,0,0.6)', letterSpacing: '-1px'}}>
               {movies.length > 0 ? movies[0].title : 'Нет доступного контента'}
             </h1>
             <div style={{display: 'flex', gap: '16px'}}>
               <div style={{display: 'flex', alignItems: 'center', gap: '12px', background: 'rgba(255,255,255,0.1)', backdropFilter: 'blur(10px)', color: '#fff', padding: '16px 36px', borderRadius: '30px', fontSize: '18px', fontWeight: 600, border: '1px solid rgba(255,255,255,0.2)'}}>
                 <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="currentColor"><polygon points="5 3 19 12 5 21 5 3"></polygon></svg>
                 Выберите карточку для запуска
               </div>
             </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <>
      <div 
        className="ambient-bg" 
        style={{ 
          backgroundImage: hoveredPoster ? `url(${hoveredPoster})` : (featuredMovie && !searchQuery && activeTab === 'library' ? `url(${featuredMovie.poster})` : 'none'),
          backgroundPosition: `${mousePos.x}% ${mousePos.y}%`
        }}
      ></div>
      
      <div 
        className="mouse-spotlight" 
        style={{ left: `${mousePos.x}vw`, top: `${mousePos.y}vh` }}
      ></div>

      <div className="app-container">
        <header className="header" style={{flexDirection: 'column', alignItems: 'stretch'}}>
          <div className="header-top-row" style={{display: 'flex', justifyContent: 'space-between', alignItems: 'center', width: '100%'}}>
            <div className="logo" style={{cursor: 'pointer'}} onClick={() => {setSearchQuery(''); setActiveTab('library'); setCurrentFolder('');}}>
              <Film color="currentColor" size={38} />
              <span>Sonor</span>Flix
            </div>
            
            <div className="nav-buttons" style={{display: 'flex', gap: '1rem', alignItems: 'center'}}>
              <div 
                className={`tab-btn ${activeTab === 'library' ? 'active' : ''}`}
                onClick={() => setActiveTab('library')}
                style={{cursor: 'pointer', fontWeight: activeTab === 'library' ? 'bold' : 'normal', padding: '0.5rem 1rem'}}
              >
                Библиотека
              </div>

              <div 
                className={`tab-btn ${activeTab === 'anime' ? 'active' : ''}`}
                onClick={() => setActiveTab('anime')}
                style={{cursor: 'pointer', fontWeight: activeTab === 'anime' ? 'bold' : 'normal', padding: '0.5rem 1rem', color: '#ff6b6b', display: 'flex', alignItems: 'center', gap: '6px'}}
              >
                <Film size={16} /> Аниме
              </div>

              <div 
                  className={`tab-btn hide-on-mobile ${activeTab === 'steam' ? 'active' : ''}`}
                  onClick={() => setActiveTab('steam')}
                style={{cursor: 'pointer', fontWeight: activeTab === 'steam' ? 'bold' : 'normal', padding: '0.5rem 1rem', color: '#66c0f4'}}
              >
                Steam Link
              </div>
              
              {activeDownloads.length > 0 && (
                <div className="active-dl-badge" onClick={() => setShowDownloader(true)} style={{cursor: 'pointer'}}>
                  <div className="spinner"></div> Загрузок: {activeDownloads.length}
                </div>
              )}
              <button className="btn" onClick={() => setShowDownloader(!showDownloader)}>
                <DownloadCloud size={20} /> Загрузить медиа
              </button>
            </div>
          </div>
        </header>

        <main className="main-content">

          {activeTab === 'anime' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '1.5rem', animation: 'fadeIn 0.4s ease', width: '100%' }}>
              <div style={{ background: 'rgba(20,20,25,0.75)', backdropFilter: 'blur(16px)', padding: '2rem', borderRadius: '24px', border: '1px solid rgba(255,255,255,0.08)' }}>
                <h2 className="section-title" style={{ display: 'flex', alignItems: 'center', gap: '12px', fontSize: '2rem', margin: 0 }}>
                  <Film size={32} color="#ff6b6b" /> Поиск и Скачивание Аниме
                </h2>
                <p style={{ color: 'var(--text-secondary)', marginTop: '0.5rem', marginBottom: '1.5rem' }}>
                  Удобный поиск по AniLibria, Shikimori и Nyaa. Скачивание отдельных серий в 1080p/720p или всего сезона через Торрент.
                </p>

                <div style={{ display: 'flex', gap: '1rem', flexWrap: 'wrap', marginBottom: '1rem' }}>
                  <input 
                    type="text"
                    className="url-input"
                    placeholder="Введите название аниме (например: Магическая битва, Наруто, Клинок...)"
                    value={animeSearchQuery}
                    onChange={e => setAnimeSearchQuery(e.target.value)}
                    onKeyDown={e => e.key === 'Enter' && searchAnime()}
                    style={{ flex: '1 1 280px', minWidth: 0, maxWidth: '100%' }}
                  />

                  <select 
                    value={animeSource} 
                    onChange={e => setAnimeSource(e.target.value)}
                    style={{ background: '#1a1a24', color: '#fff', border: '1px solid #333', borderRadius: '12px', padding: '0 1rem', fontSize: '0.95rem', cursor: 'pointer', flex: '0 1 auto', minWidth: 0, maxWidth: '100%' }}
                  >
                    <option value="anilibria">Все источники (AniLibria + AniList + Shikimori)</option>
                    <option value="shikimori">Только Shikimori (Каталог)</option>
                    <option value="nyaa">Nyaa.si (Японский/Субтитры Торренты)</option>
                  </select>

                  <button className="btn" onClick={searchAnime} disabled={animeSearching} style={{ padding: '0 2rem' }}>
                    <Search size={18} /> {animeSearching ? 'Поиск...' : 'Найти'}
                  </button>
                </div>

                {/* Quick Search tags */}
                <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'center' }}>
                  <span style={{ fontSize: '0.85rem', color: '#888' }}>Популярное:</span>
                  {['Магическая битва', 'Соло Левелинг', 'Клинок рассекающий демонов', 'Атака титанов', 'Человек-бензопила', 'Наруто'].map(tag => (
                    <span 
                      key={tag} 
                      onClick={() => { setAnimeSearchQuery(tag); }} 
                      style={{ background: 'rgba(255,255,255,0.06)', padding: '4px 12px', borderRadius: '20px', fontSize: '0.85rem', cursor: 'pointer', border: '1px solid rgba(255,255,255,0.1)', transition: 'all 0.2s' }}
                      onMouseOver={e => e.currentTarget.style.borderColor = 'var(--accent-color)'}
                      onMouseOut={e => e.currentTarget.style.borderColor = 'rgba(255,255,255,0.1)'}
                    >
                      {tag}
                    </span>
                  ))}
                </div>
              </div>

              {/* Search Results Grid */}
              {animeResults.length > 0 && (
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))', gap: '1.5rem', marginTop: '1rem' }}>
                  {animeResults.map(item => (
                    <div 
                      key={item.id}
                      onClick={() => openAnimeDetail(item)}
                      style={{
                        background: '#16161e', borderRadius: '16px', overflow: 'hidden', cursor: 'pointer',
                        border: '1px solid rgba(255,255,255,0.08)', transition: 'all 0.3s cubic-bezier(0.2, 0, 0, 1)',
                        display: 'flex', flexDirection: 'column'
                      }}
                      onMouseOver={e => {
                        e.currentTarget.style.transform = 'translateY(-6px)';
                        e.currentTarget.style.borderColor = 'rgba(255,255,255,0.3)';
                        e.currentTarget.style.boxShadow = '0 12px 30px rgba(0,0,0,0.5)';
                      }}
                      onMouseOut={e => {
                        e.currentTarget.style.transform = 'translateY(0)';
                        e.currentTarget.style.borderColor = 'rgba(255,255,255,0.08)';
                        e.currentTarget.style.boxShadow = 'none';
                      }}
                    >
                      {item.poster ? (
                        <div style={{ height: '310px', overflow: 'hidden', position: 'relative' }}>
                          <img src={item.poster} alt={item.title} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                          {item.year && (
                            <span style={{ position: 'absolute', top: '10px', right: '10px', background: 'rgba(0,0,0,0.75)', backdropFilter: 'blur(8px)', color: '#fff', padding: '4px 10px', borderRadius: '12px', fontSize: '0.8rem', fontWeight: 600 }}>
                              {item.year}
                            </span>
                          )}
                          {item.episodesTotal > 0 && (
                            <span style={{ position: 'absolute', bottom: '10px', left: '10px', background: 'rgba(229, 9, 20, 0.85)', backdropFilter: 'blur(8px)', color: '#fff', padding: '4px 10px', borderRadius: '12px', fontSize: '0.8rem', fontWeight: 600 }}>
                              {item.episodesTotal} серий
                            </span>
                          )}
                        </div>
                      ) : (
                        <div style={{ height: '310px', background: '#222', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                          <Film size={40} color="#666" />
                        </div>
                      )}

                      <div style={{ padding: '1rem', display: 'flex', flexDirection: 'column', gap: '0.4rem', flex: 1 }}>
                        <h3 style={{ margin: 0, fontSize: '1.05rem', fontWeight: 600, color: '#fff', lineClamp: 2, WebkitLineClamp: 2, display: '-webkit-box', WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>
                          {item.title}
                        </h3>
                        {item.titleEn && (
                          <p style={{ margin: 0, fontSize: '0.85rem', color: '#888', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                            {item.titleEn}
                          </p>
                        )}
                        {item.magnet && (
                          <div style={{ marginTop: 'auto', display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '0.85rem', color: '#aaa' }}>
                            <span style={{ display: 'flex', alignItems: 'center', gap: '4px' }}><HardDrive size={13} /> {item.size}</span>
                            <span style={{ color: '#4CAF50', display: 'flex', alignItems: 'center', gap: '4px' }}><Users size={13} /> {item.seeders}</span>
                          </div>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {/* Detail Modal */}
              {selectedAnime && (
                <div 
                  style={{
                    position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.85)', backdropFilter: 'blur(16px)',
                    zIndex: 999, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '2rem'
                  }}
                  onClick={() => setSelectedAnime(null)}
                >
                  <div 
                    style={{
                      background: '#161622', borderRadius: '24px', width: '100%', maxWidth: '900px', maxHeight: '90vh',
                      overflow: 'hidden', border: '1px solid rgba(255,255,255,0.15)', display: 'flex', flexDirection: 'column',
                      position: 'relative', boxShadow: '0 25px 60px rgba(0,0,0,0.8)'
                    }}
                    onClick={e => e.stopPropagation()}
                  >
                    {/* Close button */}
                    <button 
                      onClick={() => setSelectedAnime(null)}
                      style={{ position: 'absolute', top: '16px', right: '16px', background: 'rgba(255,255,255,0.1)', border: 'none', color: '#fff', borderRadius: '50%', width: '38px', height: '38px', display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer', zIndex: 10 }}
                    >
                      <X size={20} />
                    </button>

                    {/* Header Banner */}
                    <div style={{ display: 'flex', gap: '1.5rem', padding: '2rem', background: 'linear-gradient(180deg, rgba(30,30,45,0.9) 0%, rgba(22,22,34,1) 100%)', borderBottom: '1px solid rgba(255,255,255,0.08)' }}>
                      {selectedAnime.poster && (
                        <img src={selectedAnime.poster} alt={selectedAnime.title} style={{ width: '140px', height: '210px', borderRadius: '16px', objectFit: 'cover', flexShrink: 0, boxShadow: '0 8px 24px rgba(0,0,0,0.5)' }} />
                      )}
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem', flex: 1, overflow: 'hidden' }}>
                        <h2 style={{ margin: 0, fontSize: '1.8rem', color: '#fff' }}>{selectedAnime.title}</h2>
                        {selectedAnime.titleEn && <p style={{ margin: 0, color: '#aaa', fontSize: '1rem' }}>{selectedAnime.titleEn}</p>}
                        
                        {animeDetail && (
                          <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', margin: '0.4rem 0' }}>
                            {animeDetail.year && <span style={{ background: 'rgba(255,255,255,0.1)', padding: '4px 10px', borderRadius: '12px', fontSize: '0.85rem' }}>{animeDetail.year}</span>}
                            {animeDetail.genres?.map(g => (
                              <span key={g} style={{ background: 'rgba(229, 9, 20, 0.2)', color: '#ff6b6b', border: '1px solid rgba(229, 9, 20, 0.3)', padding: '4px 10px', borderRadius: '12px', fontSize: '0.85rem' }}>{g}</span>
                            ))}
                          </div>
                        )}

                        <p style={{ margin: 0, fontSize: '0.9rem', color: '#ccc', maxHeight: '80px', overflowY: 'auto', lineHeight: 1.4 }}>
                          {animeDetail?.synopsis || selectedAnime.synopsis || 'Описание отсутствует.'}
                        </p>
                      </div>
                    </div>

                    {/* Modal Tabs Header */}
                    {animeDetail && (
                      <div style={{ display: 'flex', borderBottom: '1px solid rgba(255,255,255,0.08)', background: '#12121b' }}>
                        <button 
                          onClick={() => setAnimeModalTab('episodes')}
                          style={{ flex: 1, padding: '1rem', background: 'none', border: 'none', color: animeModalTab === 'episodes' ? 'var(--accent-color)' : '#888', borderBottom: animeModalTab === 'episodes' ? '3px solid var(--accent-color)' : 'none', fontWeight: 600, fontSize: '1rem', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '8px' }}
                        >
                          <Tv size={17} /> Серии ({animeDetail.episodes?.length || 0})
                        </button>
                        <button 
                          onClick={() => setAnimeModalTab('torrents')}
                          style={{ flex: 1, padding: '1rem', background: 'none', border: 'none', color: animeModalTab === 'torrents' ? 'var(--accent-color)' : '#888', borderBottom: animeModalTab === 'torrents' ? '3px solid var(--accent-color)' : 'none', fontWeight: 600, fontSize: '1rem', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '8px' }}
                        >
                          <DownloadCloud size={17} /> Торренты ({animeDetail.torrents?.length || 0})
                        </button>
                      </div>
                    )}

                    {/* Modal Body */}
                    <div style={{ padding: '1.5rem', overflowY: 'auto', flex: 1 }}>
                      {loadingDetail ? (
                        <div style={{ padding: '3rem', textAlign: 'center', color: '#aaa' }}>
                          <div className="spinner" style={{ margin: '0 auto 1rem' }}></div>
                          Загрузка информации о сериях и качестве...
                        </div>
                      ) : animeDetail && animeModalTab === 'episodes' ? (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
                          {/* Controls toolbar */}
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '1rem', background: 'rgba(255,255,255,0.04)', padding: '1rem', borderRadius: '16px' }}>
                            <div style={{ display: 'flex', gap: '0.5rem' }}>
                              <button 
                                className="btn" 
                                style={{ padding: '0.4rem 0.8rem', fontSize: '0.85rem' }}
                                onClick={() => setSelectedEpisodes(new Set(animeDetail.episodes.map(e => e.id)))}
                              >
                                Выбрать все
                              </button>
                              <button 
                                className="btn" 
                                style={{ padding: '0.4rem 0.8rem', fontSize: '0.85rem', background: '#333' }}
                                onClick={() => setSelectedEpisodes(new Set())}
                              >
                                Снять выбор
                              </button>
                            </div>

                            <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                              <span style={{ fontSize: '0.9rem', color: '#aaa' }}>Качество:</span>
                              <select 
                                value={animeQuality} 
                                onChange={e => setAnimeQuality(e.target.value)}
                                style={{ background: '#222', color: '#fff', border: '1px solid #444', padding: '0.4rem 0.8rem', borderRadius: '8px', cursor: 'pointer' }}
                              >
                                <option value="1080p">1080p (Full HD)</option>
                                <option value="720p">720p (HD)</option>
                                <option value="480p">480p (SD)</option>
                              </select>
                            </div>
                          </div>

                          {/* Episodes List */}
                          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(240px, 1fr))', gap: '0.8rem', maxHeight: '350px', overflowY: 'auto', paddingRight: '6px' }}>
                            {animeDetail.episodes.map(ep => {
                              const isChecked = selectedEpisodes.has(ep.id);
                              return (
                                <div 
                                  key={ep.id}
                                  onClick={() => {
                                    const next = new Set(selectedEpisodes);
                                    if (isChecked) next.delete(ep.id);
                                    else next.add(ep.id);
                                    setSelectedEpisodes(next);
                                  }}
                                  style={{
                                    display: 'flex', alignItems: 'center', gap: '10px', padding: '0.8rem 1rem',
                                    background: isChecked ? 'rgba(229, 9, 20, 0.15)' : 'rgba(255,255,255,0.04)',
                                    border: isChecked ? '1px solid rgba(229, 9, 20, 0.5)' : '1px solid transparent',
                                    borderRadius: '12px', cursor: 'pointer', transition: 'all 0.2s'
                                  }}
                                >
                                  <input 
                                    type="checkbox" 
                                    checked={isChecked} 
                                    onChange={() => {}} 
                                    style={{ cursor: 'pointer', width: '18px', height: '18px', accentColor: 'var(--accent-color)' }}
                                  />
                                  <span style={{ fontSize: '0.95rem', color: '#fff', fontWeight: isChecked ? 600 : 400 }}>
                                    {ep.name}
                                  </span>
                                </div>
                              );
                            })}
                          </div>

                          {/* Download Button */}
                          <button 
                            className="btn" 
                            disabled={selectedEpisodes.size === 0}
                            onClick={handleDownloadSelectedEpisodes}
                            style={{ width: '100%', padding: '1rem', marginTop: '1rem', fontSize: '1.1rem', background: 'var(--accent-color)', fontWeight: 600, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '10px' }}
                          >
                            <DownloadCloud size={20} /> Скачать выбранные серии ({selectedEpisodes.size})
                          </button>
                        </div>
                      ) : animeDetail && animeModalTab === 'torrents' ? (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
                          {animeDetail.torrents.length === 0 ? (
                            <p style={{ color: '#aaa', textAlign: 'center' }}>Торренты не найдены.</p>
                          ) : (
                            animeDetail.torrents.map(t => (
                              <div 
                                key={t.id}
                                style={{
                                  display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '1.2rem',
                                  background: 'rgba(255,255,255,0.04)', borderRadius: '16px', border: '1px solid rgba(255,255,255,0.08)'
                                }}
                              >
                                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.3rem' }}>
                                  <span style={{ color: '#fff', fontWeight: 600, fontSize: '1.05rem' }}>{t.label}</span>
                                  <div style={{ display: 'flex', gap: '1rem', fontSize: '0.85rem', color: '#aaa' }}>
                                    <span style={{ background: '#333', padding: '2px 8px', borderRadius: '6px', color: '#ffca28' }}>{t.quality}</span>
                                    <span style={{ display: 'flex', alignItems: 'center', gap: '4px' }}><HardDrive size={13} /> {t.size}</span>
                                    <span style={{ color: '#4CAF50', display: 'flex', alignItems: 'center', gap: '4px' }}><Users size={13} /> {t.seeders} сидов</span>
                                  </div>
                                </div>

                                <div style={{ display: 'flex', gap: '0.6rem' }}>
                                  <button
                                    className="btn"
                                    disabled={openingTorrent}
                                    onClick={() => handleWatchNowTorrent(t)}
                                    style={{ padding: '0.6rem 1.2rem', fontSize: '0.9rem', display: 'flex', alignItems: 'center', gap: '6px', background: 'var(--accent-color)', opacity: openingTorrent ? 0.6 : 1 }}
                                  >
                                    <Play size={16} /> {openingTorrent ? 'Открываю...' : 'Смотреть сразу'}
                                  </button>
                                  <button
                                    className="btn"
                                    onClick={() => handleDownloadAnimeTorrent(t)}
                                    style={{ padding: '0.6rem 1.2rem', fontSize: '0.9rem', display: 'flex', alignItems: 'center', gap: '6px' }}
                                  >
                                    <DownloadCloud size={16} /> Скачать в библиотеку
                                  </button>
                                </div>
                              </div>
                            ))
                          )}
                        </div>
                      ) : selectedAnime.magnet ? (
                        <div style={{ padding: '2rem', textAlign: 'center' }}>
                          <p style={{ fontSize: '1.1rem', marginBottom: '1.5rem', color: '#fff' }}>{selectedAnime.title}</p>
                          <div style={{ display: 'flex', gap: '1rem', justifyContent: 'center' }}>
                            <button
                              className="btn"
                              disabled={openingTorrent}
                              onClick={() => handleWatchNowTorrent(selectedAnime)}
                              style={{ padding: '1rem 2rem', fontSize: '1.1rem', background: 'var(--accent-color)', display: 'inline-flex', alignItems: 'center', gap: '10px', opacity: openingTorrent ? 0.6 : 1 }}
                            >
                              <Play size={20} /> {openingTorrent ? 'Открываю...' : 'Смотреть сразу'}
                            </button>
                            <button
                              className="btn"
                              onClick={() => handleDownloadAnimeTorrent(selectedAnime)}
                              style={{ padding: '1rem 2rem', fontSize: '1.1rem', display: 'inline-flex', alignItems: 'center', gap: '10px' }}
                            >
                              <DownloadCloud size={20} /> Скачать в библиотеку
                            </button>
                          </div>
                        </div>
                      ) : (
                        <p style={{ color: '#aaa', textAlign: 'center', padding: '2rem' }}>
                          Не найдено ни на AniLibria, ни на Nyaa — недоступно для скачивания.
                        </p>
                      )}
                    </div>
                  </div>
                </div>
              )}

              {/* Выбор серии для мгновенного просмотра батч-торрента */}
              {torrentFilePicker && (
                <div
                  style={{
                    position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.85)', backdropFilter: 'blur(16px)',
                    zIndex: 1000, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '2rem'
                  }}
                  onClick={() => setTorrentFilePicker(null)}
                >
                  <div
                    style={{
                      background: '#161622', borderRadius: '24px', width: '100%', maxWidth: '600px', maxHeight: '80vh',
                      overflowY: 'auto', border: '1px solid rgba(255,255,255,0.15)', padding: '1.5rem',
                      boxShadow: '0 25px 60px rgba(0,0,0,0.8)'
                    }}
                    onClick={e => e.stopPropagation()}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1rem' }}>
                      <h3 style={{ margin: 0, color: '#fff' }}>{torrentFilePicker.title} — выбери серию</h3>
                      <button
                        onClick={() => setTorrentFilePicker(null)}
                        style={{ background: 'rgba(255,255,255,0.1)', border: 'none', color: '#fff', borderRadius: '50%', width: '32px', height: '32px', display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer' }}
                      >
                        <X size={16} />
                      </button>
                    </div>
                    <p style={{ color: '#888', fontSize: '0.85rem', marginTop: 0, marginBottom: '1rem' }}>
                      Все серии уже качаются в библиотеку в фоне — можно начать смотреть любую, не дожидаясь докачки.
                    </p>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
                      {[...torrentFilePicker.files].sort((a, b) => (a.episode ?? 9999) - (b.episode ?? 9999)).map(f => (
                        <div
                          key={f.index}
                          onClick={() => playTorrentFile(torrentFilePicker.infoHash, torrentFilePicker.title, f)}
                          style={{
                            display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '0.8rem 1rem',
                            background: 'rgba(255,255,255,0.04)', borderRadius: '12px', border: '1px solid rgba(255,255,255,0.08)', cursor: 'pointer'
                          }}
                          onMouseOver={e => e.currentTarget.style.borderColor = 'var(--accent-color)'}
                          onMouseOut={e => e.currentTarget.style.borderColor = 'rgba(255,255,255,0.08)'}
                        >
                          <div style={{ display: 'flex', alignItems: 'center', gap: '0.8rem', overflow: 'hidden' }}>
                            {f.episode != null && (
                              <span
                                title={f.episodeSource === 'llm' ? 'Номер серии определён через LLM' : 'Номер серии определён по имени файла'}
                                style={{ background: 'rgba(229, 9, 20, 0.85)', color: '#fff', padding: '3px 10px', borderRadius: '10px', fontSize: '0.8rem', fontWeight: 600, flexShrink: 0 }}
                              >
                                Серия {f.episode}
                              </span>
                            )}
                            <span style={{ color: '#ccc', fontSize: '0.85rem', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{f.name}</span>
                          </div>
                          <Play size={18} color="var(--accent-color)" style={{ flexShrink: 0 }} />
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}

          {activeTab === 'steam' && (
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', marginTop: '2rem', animation: 'fadeIn 0.5s ease', width: '100%' }}>
              <h2 className="section-title" style={{ color: '#66c0f4' }}>Облачный Гейминг (Steam)</h2>
              <p style={{ color: 'var(--text-secondary)', marginBottom: '1.5rem' }}>
                Полноценный рабочий стол Linux с запущенным Steam. Управляй мышкой и клавиатурой прямо из браузера.
              </p>
              <button 
                className="hero-btn primary"
                onClick={() => {
                  fetch('http://192.168.0.117:5000/api/steam/start')
                    .then(() => alert('Steam запущен на сервере! (может потребоваться несколько секунд для его загрузки на экране)'))
                    .catch(e => console.error(e));
                }}
                style={{
                  fontSize: '1.1rem', padding: '0.8rem 2rem', marginBottom: '1.5rem',
                  backgroundColor: '#171a21', color: '#66c0f4', border: '2px solid #66c0f4', boxShadow: 'none'
                }}
              >
                ЗАПУСТИТЬ STEAM НА СЕРВЕРЕ
              </button>
              <div style={{ 
                width: '100%', maxWidth: '1280px', height: '70vh', 
                border: '2px solid #333', borderRadius: '12px', overflow: 'hidden', 
                boxShadow: '0 10px 40px rgba(102, 192, 244, 0.15)', background: '#000' 
              }}>
                <iframe 
                  src="http://192.168.0.117:6080/vnc.html?autoconnect=true&resize=scale"
                  width="100%"
                  height="100%"
                  frameBorder="0"
                  title="Steam Link noVNC"
                ></iframe>
              </div>
              <p style={{ color: 'var(--text-secondary)', marginTop: '1rem', fontSize: '0.9rem' }}>
                Если изображение не появилось, нажмите «Connect» внутри фрейма. 
                <br />(Пароль для VNC не требуется).
              </p>
            </div>
          )}

          {activeTab === 'library' && (
            <>
              {showDownloader && (
            <div className="downloader-panel">
              <h2 className="section-title">Менеджер загрузок</h2>
              <p style={{color: 'var(--text-secondary)', marginBottom: '1.5rem'}}>TikTok / YouTube / Instagram / Torrents напрямую на твой сервер</p>
              <div style={{ display: 'flex', gap: '1rem', marginBottom: '1.5rem', borderBottom: '1px solid #333', paddingBottom: '0.5rem' }}>
                <div 
                  onClick={() => setDownloaderTab('direct')} 
                  style={{ cursor: 'pointer', fontWeight: downloaderTab === 'direct' ? 'bold' : 'normal', color: downloaderTab === 'direct' ? 'var(--accent-color)' : '#888' }}
                >Прямые ссылки / Торренты</div>
                <div 
                  onClick={() => setDownloaderTab('youtube')} 
                  style={{ cursor: 'pointer', fontWeight: downloaderTab === 'youtube' ? 'bold' : 'normal', color: downloaderTab === 'youtube' ? 'var(--accent-color)' : '#888' }}
                >Поиск YouTube</div>
              </div>

              {downloaderTab === 'direct' && (
                <>
                  <div className="input-group" style={{alignItems: 'flex-start'}}>
                    <textarea 
                      className="url-input" 
                      rows="4"
                      placeholder="Вставь ссылки сюда, можно несколько сразу (по одной на строку)..."
                      value={dlUrl}
                      onChange={e => setDlUrl(e.target.value)}
                      style={{resize: 'vertical', minHeight: '100px'}}
                    />
                    <button className="btn" onClick={handleFetchFormats} disabled={fetchingInfo} style={{height: '100px'}}>
                      {fetchingInfo ? 'Обработка...' : 'Скачать'}
                    </button>
                  </div>
                  
                  {dlInfo && (
                    <div className="dl-info-card">
                      {dlInfo.thumbnail && (
                        <img src={dlInfo.thumbnail} alt="thumb" className="dl-thumbnail" />
                      )}
                      <div className="dl-details">
                        <h3 className="dl-title">{dlInfo.title}</h3>
                        <p style={{marginBottom: '1rem', color: 'var(--text-secondary)'}}>Выберите качество:</p>
                        
                        <div className="format-selector">
                          <button className="format-btn active" onClick={() => handleDownload('best')} style={{display: 'flex', alignItems: 'center', gap: '8px'}}>
                            <Sparkles size={16} /> АВТО (Лучшее качество)
                          </button>
                          {dlInfo.formats.map(f => (
                            <button key={f.format_id} className="format-btn" onClick={() => handleDownload('custom', f.format_id)}>
                              {f.resolution} {f.fps} <small style={{opacity: 0.5}}>({f.filesize})</small>
                            </button>
                          ))}
                        </div>
                      </div>
                    </div>
                  )}
                </>
              )}

              {downloaderTab === 'youtube' && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
                  <div className="share-row" style={{ display: 'flex', gap: '1rem' }}>
                    <input 
                      type="text" 
                      className="url-input" 
                      placeholder="Поиск по YouTube (например: MrBeast)..."
                      value={ytSearchQuery}
                      onChange={e => setYtSearchQuery(e.target.value)}
                      onKeyDown={e => e.key === 'Enter' && searchYouTube()}
                    />
                    <button className="btn" onClick={searchYouTube} disabled={ytSearching}>
                      <Search size={20} /> {ytSearching ? 'Ищем...' : 'Найти'}
                    </button>
                  </div>

                  {ytResults.length > 0 && (
                    <>
                      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(200px, 1fr))', gap: '1rem', maxHeight: '400px', overflowY: 'auto', paddingRight: '10px' }}>
                        {ytResults.map(res => {
                          const isSelected = ytSelected.has(res.url);
                          return (
                            <div 
                              key={res.id} 
                              onClick={() => {
                                const newSet = new Set(ytSelected);
                                if (isSelected) newSet.delete(res.url);
                                else newSet.add(res.url);
                                setYtSelected(newSet);
                              }}
                              style={{ 
                                background: isSelected ? 'rgba(229, 9, 20, 0.2)' : '#222', 
                                border: `2px solid ${isSelected ? 'var(--accent-color)' : 'transparent'}`, 
                                borderRadius: '8px', overflow: 'hidden', cursor: 'pointer', position: 'relative'
                              }}
                            >
                              <img src={res.thumbnails?.[0]?.url || ''} alt="" style={{ width: '100%', height: '120px', objectFit: 'cover' }} />
                              <div style={{ padding: '0.5rem', fontSize: '0.9rem' }}>
                                <strong style={{ display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>{res.title}</strong>
                                <div style={{ color: 'var(--text-secondary)', fontSize: '0.8rem', marginTop: '4px' }}>{res.duration_string}</div>
                              </div>
                              {isSelected && <CheckCircle size={24} color="var(--accent-color)" style={{ position: 'absolute', top: '5px', right: '5px', background: 'rgba(0,0,0,0.5)', borderRadius: '50%' }} />}
                            </div>
                          );
                        })}
                      </div>
                      <button 
                        className="hero-btn primary" 
                        onClick={handleYtDownloadSelected}
                        disabled={ytSelected.size === 0}
                        style={{ marginTop: '1rem', width: '100%', opacity: ytSelected.size === 0 ? 0.5 : 1 }}
                      >
                        Скачать выбранные ({ytSelected.size})
                      </button>
                    </>
                  )}
                </div>
              )}

              {activeDownloads.length > 0 && (
                <div className="active-downloads-section" style={{marginTop: '2rem'}}>
                  <h3 className="section-title" style={{fontSize: '1.4rem'}}>Текущие загрузки</h3>
                  <div style={{display: 'flex', flexDirection: 'column', gap: '1rem', marginTop: '1rem'}}>
                    {activeDownloads.map(dl => (
                      <div key={dl.id} className="active-dl-card" style={{display: 'flex', justifyContent: 'space-between', alignItems: 'center', background: 'var(--bg-color)', border: '1px solid var(--border-color)', padding: '1rem', borderRadius: '4px'}}>
                        <div style={{flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap'}}>
                          <strong>{dl.title || 'Torrent Download'}</strong>
                          <div style={{fontSize: '0.8rem', color: 'var(--text-secondary)'}}>
                            {dl.type === 'torrent' ? `Скорость: ${dl.speed} | Прогресс: ${dl.progress}` : 'Загрузка yt-dlp...'}
                          </div>
                        </div>
                        <button className="btn" onClick={() => cancelDownload(dl.id)}>
                          <X size={16} /> Отменить
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
              {!showDownloader && featuredMovie && !searchQuery && (
            <div className="hero-banner">
              <div className="hero-content">
                <h1 className="hero-title">{featuredMovie.title}</h1>
                <p className="hero-desc">{featuredMovie.description && featuredMovie.description.substring(0, 150)}...</p>
                <div className="hero-actions">
                  <button className="hero-btn primary" onClick={() => handlePlayMovie(featuredMovie, movies)}>
                    <Play size={24} fill="currentColor" /> Смотреть
                  </button>
                </div>
              </div>
              <div className="hero-gradient"></div>
              <img src={featuredMovie.poster} alt="hero" className="hero-bg-img" />
            </div>
          )}

          <div className="search-container">
            {currentFolder && (
              <button 
                className="btn" 
                onClick={handleBackFolder}
                style={{ marginRight: '1rem', display: 'flex', alignItems: 'center', gap: '8px' }}
              >
                <ArrowLeft size={20} /> Назад
              </button>
            )}
            <input 
              type="text" 
              className="search-input" 
              placeholder="Поиск по смыслу, автору или названию..."
              value={searchQuery}
              onChange={e => setSearchQuery(e.target.value)}
            />
          </div>

          {loading ? <div className="loader">Загрузка библиотеки...</div> : null}
          
          {Object.entries(groupedMovies).map(([category, catMovies]) => (
            <div key={category} className="category-section">
              <div className="category-header">
                <h3>{category}</h3>
                <span className="category-count">{catMovies.length} видео</span>
              </div>
              <div className="movie-grid">
                {catMovies.map(movie => {
                  if (movie.type === 'folder') {
                    return (
                      <div 
                        key={movie.id} 
                        className="movie-card" 
                        onClick={() => setCurrentFolder(currentFolder ? `${currentFolder}/${movie.filename}` : movie.filename)}
                      >
                        <div className="poster-container" style={{background: '#222', display: 'flex', alignItems: 'center', justifyContent: 'center'}}>
                          <Folder size={64} color="var(--accent-color)" />
                          <button 
                            className="delete-movie-btn"
                            onClick={(e) => handleDelete(e, movie.filename, true)}
                            title="Удалить папку"
                          >
                            <Trash2 size={18} />
                          </button>
                          <button 
                            className="delete-movie-btn"
                            style={{ top: '45px' }}
                            onClick={(e) => openShareModal(e, movie.filename, movie.title, true)}
                            title="Поделиться папкой"
                          >
                            <Share2 size={18} />
                          </button>
                        </div>
                        <div className="movie-info">
                          <div className="movie-title">{movie.title}</div>
                        </div>
                      </div>
                    );
                  }

                  const watchedPercent = movie.progress.duration > 0 ? (movie.progress.time / movie.progress.duration) * 100 : 0;
                  const isFinished = watchedPercent > 95;

                  return (
                    <div 
                      key={movie.id} 
                      className="movie-card" 
                      onClick={() => handlePlayMovie(movie, catMovies)}
                      onMouseEnter={() => setHoveredPoster(movie.poster)}
                      onMouseLeave={() => setHoveredPoster(null)}
                    >
                      <div className="poster-container">
                        <img src={movie.poster} alt={movie.title} className="poster" loading="lazy" />
                        <div className="play-overlay">
                          <button className="play-button"><Play fill="currentColor" size={30} /></button>
                        </div>
                        
                        {/* Watch Progress Indicator */}
                        {watchedPercent > 0 && !isFinished && (
                          <div className="movie-card-progress">
                            <div className="movie-card-progress-bar" style={{width: `${watchedPercent}%`}}></div>
                          </div>
                        )}
                        {isFinished && (
                          <div className="movie-card-finished">
                            <CheckCircle size={16} color="white" /> Просмотрено
                          </div>
                        )}

                        <button 
                          className="delete-movie-btn"
                          onClick={(e) => handleDelete(e, movie.filename, false)}
                          title="Удалить видео"
                        >
                          <Trash2 size={18} />
                        </button>
                        <button 
                          className="delete-movie-btn"
                          style={{ top: '45px' }}
                          onClick={(e) => openShareModal(e, movie.filename, movie.title, false)}
                          title="Поделиться видео"
                        >
                          <Share2 size={18} />
                        </button>
                      </div>
                      <div className="movie-info">
                        <div className="movie-title">
                          {movie.episode != null && (
                            <span
                              title={`Номер серии определён ${movie.episodeSource === 'llm' ? 'через LLM' : 'по имени файла'}: ${movie.filename.split('/').pop()}`}
                              style={{ background: 'rgba(229, 9, 20, 0.85)', color: '#fff', padding: '2px 8px', borderRadius: '8px', fontSize: '0.75rem', fontWeight: 600, marginRight: '6px' }}
                            >
                              Серия {movie.episode}
                            </span>
                          )}
                          {movie.title}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          ))}

          {filteredMovies.length === 0 && !loading && searchQuery && (
            <div style={{textAlign: 'center', color: 'var(--text-secondary)', marginTop: '4rem'}}>
              Ничего не найдено по запросу "{searchQuery}"
            </div>
          )}
          
          {movies.length === 0 && !loading && !searchQuery && (
            <div style={{textAlign: 'center', color: 'var(--text-secondary)', marginTop: '4rem'}}>
              <h2 style={{fontFamily: 'var(--font-serif)', marginBottom: '1rem'}}>Ваша библиотека пуста</h2>
              <p>Нажмите "Загрузить медиа", чтобы добавить видео, фильмы или торренты.</p>
            </div>
          )}
            </>
          )}
        </main>

        {activeMovie && (
          <CustomVideoPlayer 
            movie={activeMovie} 
            isMinimized={isPlayerMinimized}
            onMinimize={() => setIsPlayerMinimized(true)}
            onMaximize={() => setIsPlayerMinimized(false)}
            onClose={() => { setActiveMovie(null); setIsPlayerMinimized(false); fetchMovies(); }} 
            onEnded={handleNextMovie}
            playerMode={playerMode}
            onPlayerModeChange={setPlayerMode}
            audioRepeat={audioRepeat}
            onAudioRepeatChange={setAudioRepeat}
          />
        )}

        {shareModal.show && (
          <div className="modal-overlay" onClick={() => setShareModal({show: false, target: null, title: '', isFolder: false})}>
            <div className="modal-content" onClick={e => e.stopPropagation()} style={{ maxWidth: '600px', background: 'var(--bg-color)', borderRadius: '24px', overflow: 'hidden', border: '1px solid rgba(255,255,255,0.05)', boxShadow: '0 25px 50px -12px rgba(0,0,0,0.5)' }}>
              <div style={{padding: '24px 32px', background: 'linear-gradient(to right, rgba(34,197,94,0.05), transparent)', borderBottom: '1px solid rgba(255,255,255,0.05)', display: 'flex', justifyContent: 'space-between', alignItems: 'center'}}>
                <h2 style={{margin: 0, display: 'flex', alignItems: 'center', gap: 12, fontSize: 22, fontWeight: 600}}>
                  <Share2 size={24} color="#22c55e" />
                  Поделиться
                </h2>
                <button 
                  onClick={() => setShareModal({show: false, target: null, title: '', isFolder: false})}
                  style={{background: 'transparent', border: 'none', color: '#888', cursor: 'pointer', padding: 8, display: 'flex', borderRadius: '50%', transition: 'background 0.2s'}}
                  onMouseOver={e => e.currentTarget.style.background = 'rgba(255,255,255,0.1)'}
                  onMouseOut={e => e.currentTarget.style.background = 'transparent'}
                >
                  <X size={20} />
                </button>
              </div>
              <div style={{padding: '32px'}}>
                <div style={{marginBottom: 30, display: 'flex', alignItems: 'center', gap: 15, background: 'rgba(0,0,0,0.3)', padding: '16px 20px', borderRadius: 16}}>
                  {shareModal.isFolder ? <Folder size={32} color="#888" /> : <Film size={32} color="#888" />}
                  <div style={{flex: 1, overflow: 'hidden'}}>
                    <div style={{fontSize: 13, color: '#888', marginBottom: 4}}>Объект для шаринга</div>
                    <div style={{fontSize: 16, fontWeight: 600, color: 'white', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis'}}>{shareModal.title}</div>
                  </div>
                </div>
                
                {generatedLinks.length === 0 ? (
                  <div style={{display: 'flex', flexDirection: 'column', gap: 15}}>
                    <h3 style={{margin: '0 0 10px 0', fontSize: 16, color: '#ccc', fontWeight: 500}}>Выберите режим доступа:</h3>
                    <div style={{display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 15}}>
                      <button 
                        onClick={() => generateShareLink('solo')}
                        style={{
                          padding: '20px', 
                          borderRadius: '16px', 
                          border: '1px solid rgba(255,255,255,0.1)', 
                          background: 'rgba(255,255,255,0.02)', 
                          color: 'white', 
                          cursor: 'pointer',
                          display: 'flex',
                          flexDirection: 'column',
                          alignItems: 'center',
                          gap: 12,
                          transition: 'all 0.2s'
                        }}
                        onMouseOver={e => { e.currentTarget.style.background = 'rgba(255,255,255,0.05)'; e.currentTarget.style.borderColor = 'rgba(255,255,255,0.2)'; }}
                        onMouseOut={e => { e.currentTarget.style.background = 'rgba(255,255,255,0.02)'; e.currentTarget.style.borderColor = 'rgba(255,255,255,0.1)'; }}
                      >
                        <div style={{background: 'rgba(255,255,255,0.1)', padding: 12, borderRadius: '50%'}}>
                          <Film size={24} color="#fff" />
                        </div>
                        <div>
                          <div style={{fontWeight: 600, fontSize: 15, marginBottom: 4}}>Обычный просмотр</div>
                          <div style={{fontSize: 12, color: '#888'}}>Каждый смотрит независимо</div>
                        </div>
                      </button>
                      
                      <button 
                        onClick={() => generateShareLink('sync')}
                        style={{
                          padding: '20px', 
                          borderRadius: '16px', 
                          border: '1px solid rgba(34,197,94,0.3)', 
                          background: 'rgba(34,197,94,0.05)', 
                          color: 'white', 
                          cursor: 'pointer',
                          display: 'flex',
                          flexDirection: 'column',
                          alignItems: 'center',
                          gap: 12,
                          transition: 'all 0.2s'
                        }}
                        onMouseOver={e => { e.currentTarget.style.background = 'rgba(34,197,94,0.1)'; e.currentTarget.style.boxShadow = '0 0 20px rgba(34,197,94,0.1)'; }}
                        onMouseOut={e => { e.currentTarget.style.background = 'rgba(34,197,94,0.05)'; e.currentTarget.style.boxShadow = 'none'; }}
                      >
                        <div style={{background: '#22c55e', padding: 12, borderRadius: '50%', boxShadow: '0 0 15px rgba(34,197,94,0.5)'}}>
                          <Share2 size={24} color="#000" />
                        </div>
                        <div>
                          <div style={{fontWeight: 600, fontSize: 15, marginBottom: 4, color: '#22c55e'}}>Watch Party</div>
                          <div style={{fontSize: 12, color: '#888'}}>Синхронная пауза и перемотка</div>
                        </div>
                      </button>
                    </div>
                  </div>
                ) : (
                  <div style={{animation: 'fadeIn 0.3s ease-out'}}>
                    <div style={{display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 15}}>
                      <h4 style={{margin: 0, color: 'white', fontSize: 16, fontWeight: 500}}>Ссылки готовы</h4>
                      <button 
                        onClick={() => setGeneratedLinks([])}
                        style={{background: 'none', border: 'none', color: '#22c55e', fontSize: 14, cursor: 'pointer', fontWeight: 500}}
                      >
                        Изменить режим
                      </button>
                    </div>
                    
                    <div style={{display: 'flex', flexDirection: 'column', gap: 12}}>
                      {generatedLinks.map((link, idx) => (
                        <div key={idx} className="share-row" style={{
                          display: 'flex', 
                          alignItems: 'center', 
                          gap: 15, 
                          background: 'rgba(0,0,0,0.3)', 
                          border: '1px solid rgba(255,255,255,0.05)',
                          padding: '12px 16px', 
                          borderRadius: 16,
                          transition: 'border-color 0.2s'
                        }}
                        onMouseOver={e => e.currentTarget.style.borderColor = 'rgba(34,197,94,0.3)'}
                        onMouseOut={e => e.currentTarget.style.borderColor = 'rgba(255,255,255,0.05)'}>
                          <div style={{background: 'rgba(255,255,255,0.05)', padding: 10, borderRadius: 12}}>
                            <Link size={18} color={link.name.toLowerCase().includes('radmin') ? '#22c55e' : '#aaa'} />
                          </div>
                          <div style={{flex: 1, textAlign: 'left', overflow: 'hidden'}}>
                            <div style={{fontSize: 13, color: link.name.toLowerCase().includes('radmin') ? '#22c55e' : '#aaa', fontWeight: 600, marginBottom: 2}}>{link.name}</div>
                            <div style={{fontSize: 14, color: 'white', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis'}}>{link.url}</div>
                          </div>
                          <button 
                            onClick={(e) => { 
                              const btn = e.currentTarget;
                              const originalHTML = btn.innerHTML;
                              
                              const showSuccess = () => {
                                btn.innerHTML = '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#22c55e" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg>';
                                setTimeout(() => {
                                  btn.innerHTML = originalHTML;
                                }, 1500);
                              };

                              if (navigator.clipboard && window.isSecureContext) {
                                navigator.clipboard.writeText(link.url).then(showSuccess);
                              } else {
                                const textArea = document.createElement('textarea');
                                textArea.value = link.url;
                                textArea.style.position = 'fixed';
                                textArea.style.left = '-999999px';
                                document.body.appendChild(textArea);
                                textArea.focus();
                                textArea.select();
                                try {
                                  document.execCommand('copy');
                                  showSuccess();
                                } catch (err) {
                                  console.error(err);
                                }
                                textArea.remove();
                              }
                            }}
                            title="Копировать"
                            style={{
                              background: 'transparent', 
                              border: 'none',
                              padding: 8,
                              display: 'flex', 
                              alignItems: 'center', 
                              justifyContent: 'center',
                              cursor: 'pointer',
                              transition: 'transform 0.1s',
                              color: '#888'
                            }}
                            onMouseOver={e => e.currentTarget.style.color = '#fff'}
                            onMouseOut={e => e.currentTarget.style.color = '#888'}
                            onMouseDown={e => e.currentTarget.style.transform = 'scale(0.9)'}
                            onMouseUp={e => e.currentTarget.style.transform = 'scale(1)'}
                          >
                            <Copy size={20} color="currentColor" />
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>
        )}
      </div>
    </>
  );
}

function CustomVideoPlayer({ movie, onClose, onEnded, isMinimized, onMinimize, onMaximize, syncMode, syncRoom, socket, playerMode = 'queue', onPlayerModeChange, audioRepeat = false, onAudioRepeatChange }) {
  const videoRef = useRef(null);
  const [isPlaying, setIsPlaying] = useState(true);
  const [progress, setProgress] = useState(0);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [isMuted, setIsMuted] = useState(false);
  const [showControls, setShowControls] = useState(true);
  const [isCasting, setIsCasting] = useState(false);
  const [subsEnabled, setSubsEnabled] = useState(true);
  const [playbackRate, setPlaybackRate] = useState(1);
  const timeoutRef = useRef(null);
  const lastSavedTime = useRef(0);
  // пока не знаем свежую точку — ничего не сохраняем, иначе начало видео затрёт её
  const progressReady = useRef(false);

  const emitSync = (event) => {
    if (syncMode && socket && videoRef.current) {
      socket.emit(event, { room: syncRoom, time: videoRef.current.currentTime });
    }
  };

  useEffect(() => {
    if (!syncMode || !socket || !videoRef.current) return;
    
    socket.emit('join_room', syncRoom);
    
    const handleSyncPlay = (time) => {
      if (Math.abs(videoRef.current.currentTime - time) > 1) {
        videoRef.current.currentTime = time;
      }
      videoRef.current.play();
      setIsPlaying(true);
    };
    
    const handleSyncPause = (time) => {
      videoRef.current.currentTime = time;
      videoRef.current.pause();
      setIsPlaying(false);
    };
    
    const handleSyncSeek = (time) => {
      videoRef.current.currentTime = time;
    };
    
    socket.on('sync_play', handleSyncPlay);
    socket.on('sync_pause', handleSyncPause);
    socket.on('sync_seek', handleSyncSeek);
    
    return () => {
      socket.off('sync_play', handleSyncPlay);
      socket.off('sync_pause', handleSyncPause);
      socket.off('sync_seek', handleSyncSeek);
    };
  }, [syncMode, syncRoom, socket]);

  useEffect(() => {
    if (isMinimized) {
      document.body.style.overflow = 'auto';
    } else {
      document.body.style.overflow = 'hidden';
    }
    return () => { document.body.style.overflow = 'auto'; };
  }, [isMinimized]);

  const handleMouseMove = () => {
    setShowControls(true);
    scheduleHideControls();
  };

  const isTouchDevice = () => window.matchMedia?.('(pointer: coarse)').matches;

  const scheduleHideControls = () => {
    clearTimeout(timeoutRef.current);
    timeoutRef.current = setTimeout(() => {
      // не прячем, пока активно меню настроек, идёт каст или аудио-режим
      if (isPlaying && !isCasting && !showSettings && playerMode !== 'audio') {
        setShowControls(false);
      }
    }, 3000);
  };

  // Тап/клик по видео (или пустому полю вокруг): на тач-устройствах — показать/скрыть контролы,
  // на десктопе — play/pause (как раньше)
  const handleVideoTap = () => {
    if (isMinimized || isCasting) return;
    if (showSettings) {
      setShowSettings(false);
      scheduleHideControls();
      return;
    }
    if (isTouchDevice()) {
      if (showControls) {
        setShowControls(false);
        clearTimeout(timeoutRef.current);
      } else {
        setShowControls(true);
        scheduleHideControls();
      }
    } else {
      togglePlay();
    }
  };

  const togglePlay = () => {
    if (isCasting) return;
    if (videoRef.current.paused) {
      videoRef.current.play();
      setIsPlaying(true);
      emitSync('sync_play');
    } else {
      videoRef.current.pause();
      setIsPlaying(false);
      emitSync('sync_pause');
    }
  };

  const toggleCast = async () => {
    if (isCasting) {
      await fetch(`${API_BASE}/cast`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'stop' })
      });
      setIsCasting(false);
      videoRef.current.play();
    } else {
      videoRef.current.pause();
      setIsPlaying(false);
      await fetch(`${API_BASE}/cast`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ filename: movie.filename, action: 'play' })
      });
      setIsCasting(true);
      setShowControls(true);
    }
  };

  const saveProgress = async (time, total) => {
    if (!progressReady.current || !(time > 0) || !Number.isFinite(total)) return;
    lastSavedTime.current = time;
    try {
      await fetch(`${API_BASE}/progress`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ filename: movie.filename, time, duration: total }),
        keepalive: true // дойдёт, даже если вкладку закрывают
      });
    } catch (e) {}
  };

  // Пауза, закрытие плеера или вкладки. Если позиция не менялась — молчим: вкладка,
  // забытая на паузе, не должна затирать то, что досмотрели на телефоне.
  const saveNow = () => {
    const video = videoRef.current;
    if (video && Math.abs(video.currentTime - lastSavedTime.current) > 0.5) {
      saveProgress(video.currentTime, video.duration);
    }
  };

  const handleClose = () => {
    if (!isCasting) saveNow();
    onClose();
  };

  useEffect(() => {
    window.addEventListener('pagehide', saveNow);
    return () => window.removeEventListener('pagehide', saveNow);
  }, [movie.filename]);

  // Следующая серия: смена <source> сама по себе видео не переключает
  const loadedFilename = useRef(movie.filename);
  useEffect(() => {
    if (loadedFilename.current === movie.filename) return;
    loadedFilename.current = movie.filename;
    progressReady.current = false;
    lastSavedTime.current = 0;
    videoRef.current.load();
  }, [movie.filename]);

  const handleTimeUpdate = () => {
    if (isCasting || !videoRef.current) return;
    const current = videoRef.current.currentTime;
    const total = videoRef.current.duration;
    setCurrentTime(current);
    setProgress((current / total) * 100);

    // Save progress every 5 seconds
    if (Math.abs(current - lastSavedTime.current) > 5) {
      saveProgress(current, total);
    }
  };

  const handleVideoEnded = () => {
    if (audioRepeat && videoRef.current) {
      videoRef.current.currentTime = 0;
      videoRef.current.play();
      setIsPlaying(true);
    } else {
      if (onEnded) onEnded();
    }
  };

  const [audioTracks, setAudioTracks] = useState([]);
  const [textTracks, setTextTracks] = useState([]);
  const [showSettings, setShowSettings] = useState(false);
  const canvasRef = useRef(null);

  // Ambilight effect
  useEffect(() => {
    if (isMinimized || !videoRef.current || !canvasRef.current || isCasting) return;
    
    let animationFrame;
    const drawAmbilight = () => {
      if (videoRef.current && !videoRef.current.paused && !videoRef.current.ended) {
        const ctx = canvasRef.current.getContext('2d');
        ctx.drawImage(videoRef.current, 0, 0, canvasRef.current.width, canvasRef.current.height);
      }
      animationFrame = requestAnimationFrame(drawAmbilight);
    };
    
    videoRef.current.addEventListener('play', () => {
      animationFrame = requestAnimationFrame(drawAmbilight);
    });
    
    return () => cancelAnimationFrame(animationFrame);
  }, [isMinimized, isCasting]);

  // movie.progress мог устареть, пока библиотека была открыта, поэтому спрашиваем сервер
  const resumeFromServer = async () => {
    const filename = movie.filename;
    let saved = movie.progress;
    try {
      const res = await fetch(`${API_BASE}/progress?filename=${encodeURIComponent(filename)}`);
      if (res.ok) saved = await res.json();
    } catch (e) {}
    const video = videoRef.current;
    if (!video || loadedFilename.current !== filename) return;
    if (saved && saved.time > 0 && saved.time < video.duration - 10) {
      video.currentTime = saved.time;
      lastSavedTime.current = saved.time;
    }
    progressReady.current = true;
  };

  const handleLoadedMetadata = () => {
    if (videoRef.current) {
      setDuration(videoRef.current.duration);
      resumeFromServer();
      
      // Load available tracks for the settings menu
      const aTracks = [];
      if (videoRef.current.audioTracks) {
        for (let i = 0; i < videoRef.current.audioTracks.length; i++) {
          aTracks.push(videoRef.current.audioTracks[i]);
        }
      }
      setAudioTracks(aTracks);
      
      const tTracks = [];
      if (videoRef.current.textTracks) {
        for (let i = 0; i < videoRef.current.textTracks.length; i++) {
          tTracks.push(videoRef.current.textTracks[i]);
        }
      }
      setTextTracks(tTracks);
    }
  };

  const handleProgressClick = (e) => {
    if (isCasting) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const pos = (e.clientX - rect.left) / rect.width;
    videoRef.current.currentTime = pos * videoRef.current.duration;
    emitSync('sync_seek');
  };

  const changePlaybackRate = (rate) => {
    if (videoRef.current) {
      videoRef.current.playbackRate = rate;
      setPlaybackRate(rate);
    }
  };

  const toggleMute = () => {
    videoRef.current.muted = !isMuted;
    setIsMuted(!isMuted);
  };

  const toggleFullscreen = () => {
    const elem = videoRef.current.parentElement;
    if (!document.fullscreenElement) elem.requestFullscreen().catch(err => console.log(err));
    else document.exitFullscreen();
  };

  const toggleSubtitles = () => {
    setShowSettings(!showSettings);
  };

  const selectAudioTrack = (index) => {
    if (!videoRef.current.audioTracks) return;
    for (let i = 0; i < videoRef.current.audioTracks.length; i++) {
      videoRef.current.audioTracks[i].enabled = (i === index);
    }
    setShowSettings(false);
  };

  const selectTextTrack = (index) => {
    if (!videoRef.current.textTracks) return;
    for (let i = 0; i < videoRef.current.textTracks.length; i++) {
      videoRef.current.textTracks[i].mode = (i === index) ? 'showing' : 'hidden';
    }
    setShowSettings(false);
  };

  const turnOffSubtitles = () => {
    for (let i = 0; i < videoRef.current.textTracks.length; i++) {
      videoRef.current.textTracks[i].mode = 'hidden';
    }
    setShowSettings(false);
  };

  return (
    <div className={isMinimized ? "player-minimized" : "player-overlay"} onMouseMove={handleMouseMove}>
      <button className="close-btn" onClick={handleClose} style={{ zIndex: 100 }}><X size={28} /></button>
      
      <div className={`player-wrapper ${isCasting ? 'casting-mode' : ''}`} onClick={isMinimized ? onMaximize : (e) => { if (e.target === e.currentTarget) handleVideoTap(); }} style={{cursor: isMinimized ? 'pointer' : 'default'}}>
        
        {!isMinimized && !isCasting && (
          <canvas
            ref={canvasRef}
            width="160" height="90"
            style={{
              position: 'absolute', top: '50%', left: '50%', transform: 'translate(-50%, -50%)',
              width: '100%', height: '100%', filter: 'blur(80px) saturate(200%)',
              opacity: 0.7, zIndex: -1, pointerEvents: 'none'
            }}
          />
        )}

        {isCasting ? (
          <div className="cast-screen">
            <Tv size={80} color="var(--accent-color)" />
            <h2>Воспроизводится на ТВ / Хосте</h2>
            <p>Фильм открыт на полный экран на самом сервере.</p>
            <button className="btn" onClick={toggleCast} style={{marginTop: '2rem'}}>
              Остановить трансляцию
            </button>
          </div>
        ) : (
          <>
            {/* Audio-only mode: show poster + title instead of video */}
            {playerMode === 'audio' && !isMinimized && (
              <div style={{
                position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column',
                alignItems: 'center', justifyContent: 'center', zIndex: 5, background: 'rgba(0,0,0,0.85)',
                gap: '1.5rem', pointerEvents: 'none'
              }}>
                {movie.poster ? (
                  <img src={movie.poster} alt={movie.title} style={{
                    width: '180px', height: '260px', objectFit: 'cover',
                    borderRadius: '16px', boxShadow: '0 20px 60px rgba(0,0,0,0.8)'
                  }} />
                ) : (
                  <div style={{
                    width: '180px', height: '260px', background: 'linear-gradient(135deg, #1a1a2e, #16213e)',
                    borderRadius: '16px', display: 'flex', alignItems: 'center', justifyContent: 'center'
                  }}>
                    <Headphones size={64} color="var(--accent-color, #6c63ff)" />
                  </div>
                )}
                <div style={{ textAlign: 'center', color: '#fff' }}>
                  <div style={{ fontSize: '1.4rem', fontWeight: 700, marginBottom: '0.3rem' }}>{movie.title || movie.filename}</div>
                  <div style={{ fontSize: '0.85rem', color: 'rgba(255,255,255,0.5)', display: 'flex', alignItems: 'center', gap: '6px', justifyContent: 'center' }}>
                    <Headphones size={14} /> Аудио режим
                  </div>
                </div>
              </div>
            )}
            <video 
              ref={videoRef}
              autoPlay 
              onClick={!isMinimized && !showSettings ? handleVideoTap : undefined}
              onTouchEnd={!isMinimized && !showSettings ? (e) => { e.preventDefault(); handleVideoTap(); } : undefined}
              onTimeUpdate={handleTimeUpdate}
              onPause={() => { if (!isCasting) saveNow(); }}
              onLoadedMetadata={handleLoadedMetadata}
              onEnded={handleVideoEnded}
              crossOrigin="anonymous"
              style={playerMode === 'audio' && !isMinimized
                ? { opacity: 0, pointerEvents: 'none', position: 'absolute' }
                : isMinimized ? {pointerEvents: 'none'} : {}
              }
            >
              <source src={movie.streamUrl || `${API_BASE}/stream/${encodeURIComponent(movie.filename)}`} type="video/mp4" />
              {movie.subs && movie.subs.map((s, i) => (
                <track key={i} src={s.src} kind="subtitles" srcLang={s.srclang} label={s.label} default={i === 0 && subsEnabled} />
              ))}
            </video>
          </>
        )}
        
        {!isMinimized && showSettings && (
          <div style={{
            position: 'absolute', bottom: '80px', right: '20px',
            background: 'rgba(0,0,0,0.85)', padding: '1rem', borderRadius: '8px',
            border: '1px solid #333', backdropFilter: 'blur(10px)', color: '#fff',
            zIndex: 50, minWidth: '200px'
          }}>
            <h4 style={{ marginBottom: '10px', color: 'var(--text-secondary)' }}>Аудиодорожки</h4>
            {audioTracks.length > 0 ? (
              audioTracks.map((t, i) => (
                <div key={i} onClick={() => selectAudioTrack(i)} style={{ padding: '5px', cursor: 'pointer', background: t.enabled ? '#333' : 'transparent', borderRadius: '4px' }}>
                  {t.label || `Дорожка ${i + 1}`} {t.language ? `(${t.language})` : ''}
                </div>
              ))
            ) : (
              <div style={{ fontSize: '0.8rem', opacity: 0.6 }}>Аудиодорожки не поддерживаются вашим браузером.</div>
            )}
            
            <h4 style={{ marginTop: '15px', marginBottom: '10px', color: 'var(--text-secondary)' }}>Субтитры</h4>
            <div onClick={turnOffSubtitles} style={{ padding: '5px', cursor: 'pointer', borderRadius: '4px' }}>Отключить</div>
            {textTracks.length > 0 ? (
              textTracks.map((t, i) => (
                <div key={i} onClick={() => selectTextTrack(i)} style={{ padding: '5px', cursor: 'pointer', background: t.mode === 'showing' ? '#333' : 'transparent', borderRadius: '4px' }}>
                  {t.label || `Субтитры ${i + 1}`} {t.language ? `(${t.language})` : ''}
                </div>
              ))
            ) : (
              <div style={{ fontSize: '0.8rem', opacity: 0.6 }}>Встроенных субтитров нет.</div>
            )}
            
            <h4 style={{ marginTop: '15px', marginBottom: '10px', color: 'var(--text-secondary)' }}>Скорость воспроизведения</h4>
            <div style={{ display: 'flex', gap: '5px', flexWrap: 'wrap' }}>
              {[0.25, 0.5, 0.75, 1, 1.25, 1.5, 2].map(rate => (
                <div key={rate} onClick={() => changePlaybackRate(rate)} style={{ padding: '5px 8px', cursor: 'pointer', background: playbackRate === rate ? 'var(--accent-color)' : '#333', borderRadius: '4px', fontSize: '12px' }}>
                  {rate}x
                </div>
              ))}
            </div>
          </div>
        )}

        {!isMinimized && (
          <div className={`custom-controls ${(showControls || playerMode === 'audio') ? 'active' : ''}`}>
            <div className="progress-bar" onClick={handleProgressClick}>
              <div className="progress-filled" style={{ width: `${progress}%` }}></div>
            </div>
            
            <div className="controls-main">
              <div className="controls-left">
                <button className="control-btn play-toggle-btn" onClick={togglePlay} disabled={isCasting}>
                  {isPlaying ? <Pause fill="currentColor" size={24} /> : <Play fill="currentColor" size={24} style={{marginLeft: '4px'}} />}
                </button>
                <button className="control-btn" onClick={() => skip(-10)} disabled={isCasting}><Rewind fill="currentColor" size={24} /></button>
                <button className="control-btn" onClick={() => skip(10)} disabled={isCasting}><FastForward fill="currentColor" size={24} /></button>
                <button className="control-btn" onClick={toggleMute} disabled={isCasting}>
                  {isMuted ? <VolumeX size={24} /> : <Volume2 size={24} />}
                </button>
                <div className="time-display">
                  {isCasting ? 'CASTING' : `${formatTime(currentTime)} / ${formatTime(duration)}`}
                </div>
              </div>
              
              <div className="controls-right">
                {/* Player Mode controls */}
                {onPlayerModeChange && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: '6px', marginRight: '8px' }}>
                    {/* Repeat toggle — available in any player mode */}
                    {onAudioRepeatChange && (
                      <button
                        className="control-btn"
                        onClick={() => onAudioRepeatChange(!audioRepeat)}
                        title={audioRepeat ? 'Повтор включён — нажми чтобы выключить' : 'Включить повтор'}
                        style={{
                          padding: '6px 10px', borderRadius: '8px', marginLeft: 0,
                          background: audioRepeat ? 'rgba(108,99,255,0.35)' : 'rgba(255,255,255,0.07)',
                          color: audioRepeat ? 'var(--accent-color, #6c63ff)' : 'rgba(255,255,255,0.5)',
                          border: audioRepeat ? '1px solid var(--accent-color, #6c63ff)' : '1px solid transparent',
                          transition: 'all 0.2s'
                        }}
                      >
                        <Repeat size={16} />
                      </button>
                    )}
                    {/* Audio mode toggle */}
                    <button
                      className="control-btn"
                      onClick={() => onPlayerModeChange(playerMode === 'audio' ? 'queue' : 'audio')}
                      title={playerMode === 'audio' ? 'Выйти из аудио режима' : 'Аудио режим (только звук)'}
                      style={{
                        padding: '6px 10px', borderRadius: '8px', marginLeft: 0,
                        background: playerMode === 'audio' ? 'var(--accent-color, #6c63ff)' : 'rgba(255,255,255,0.07)',
                        color: playerMode === 'audio' ? '#fff' : 'rgba(255,255,255,0.6)',
                        transition: 'all 0.2s'
                      }}
                    >
                      <Headphones size={18} />
                    </button>
                  </div>
                )}
                <button 
                  className={`control-btn cast-btn ${isCasting ? 'active-cast' : ''}`} 
                  onClick={toggleCast}
                  title="Play on Server Screen (Steam Link)"
                >
                  <Tv size={24} color={isCasting ? "var(--accent-color)" : "white"} />
                </button>
                <button className="control-btn" onClick={toggleSubtitles} title="Аудио и Субтитры" style={{marginLeft: '1rem'}}>
                  <Settings size={24} color={showSettings ? "var(--accent-color)" : "white"} />
                </button>
                <button className="control-btn" onClick={onMinimize} title="Фоновый режим (Свернуть)" style={{marginLeft: '1rem'}}>
                  <Minimize2 size={24} />
                </button>
                <button className="control-btn" onClick={toggleFullscreen} style={{marginLeft: '1rem'}}><Maximize size={24} /></button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
