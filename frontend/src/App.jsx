import { useState, useRef, useEffect } from 'react';
import { Play, X, Film, DownloadCloud, Volume2, VolumeX, Maximize, Pause, FastForward, Rewind, Tv, Trash2, Sparkles, Info } from 'lucide-react';
import './index.css';

const API_BASE = `http://${window.location.hostname}:5000/api`;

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
  const [hoveredPoster, setHoveredPoster] = useState(null);
  
  // Downloader state
  const [showDownloader, setShowDownloader] = useState(false);
  const [dlUrl, setDlUrl] = useState('');
  const [dlInfo, setDlInfo] = useState(null);
  const [fetchingInfo, setFetchingInfo] = useState(false);
  const [activeDownloads, setActiveDownloads] = useState([]);

  // Mouse spotlight
  const [mousePos, setMousePos] = useState({ x: 50, y: 50 });

  // Sounds (Synthesized to avoid needing files)
  const playHoverSound = () => {
    try {
      const AudioContext = window.AudioContext || window.webkitAudioContext;
      if (!AudioContext) return;
      const ctx = new AudioContext();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(800, ctx.currentTime);
      osc.frequency.exponentialRampToValueAtTime(300, ctx.currentTime + 0.1);
      gain.gain.setValueAtTime(0.02, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.1);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.1);
    } catch (e) {}
  };

  const playClickSound = () => {
    try {
      const AudioContext = window.AudioContext || window.webkitAudioContext;
      const ctx = new AudioContext();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(150, ctx.currentTime);
      osc.frequency.exponentialRampToValueAtTime(50, ctx.currentTime + 0.1);
      gain.gain.setValueAtTime(0.05, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.1);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.1);
    } catch (e) {}
  };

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

  useEffect(() => {
    fetchMovies();
    fetchActiveDownloads();
    const interval = setInterval(() => {
      fetchActiveDownloads();
      fetchMovies();
    }, 5000);
    return () => clearInterval(interval);
  }, []);

  const fetchMovies = async () => {
    try {
      const res = await fetch(`${API_BASE}/movies`);
      if (!res.ok) throw new Error('Failed to fetch movies');
      const data = await res.json();
      setMovies(data);
    } catch (err) {
      console.error(err);
    } finally {
      setLoading(false);
    }
  };

  const fetchActiveDownloads = async () => {
    try {
      const res = await fetch(`${API_BASE}/downloads`);
      if (res.ok) {
        const data = await res.json();
        setActiveDownloads(data);
      }
    } catch (err) {
      console.error(err);
    }
  };

  const handleDelete = async (e, filename) => {
    e.stopPropagation();
    playClickSound();
    if (!window.confirm('Точно удалить это видео?')) return;
    try {
      const res = await fetch(`${API_BASE}/movies/${encodeURIComponent(filename)}`, { method: 'DELETE' });
      if (res.ok) {
        setMovies(movies.filter(m => m.filename !== filename));
        if (hoveredPoster && hoveredPoster.includes(filename)) setHoveredPoster(null);
      } else {
        alert('Не удалось удалить файл');
      }
    } catch (err) {
      alert('Ошибка при удалении');
    }
  };

  const handleFetchFormats = async () => {
    playClickSound();
    if (!dlUrl) return;
    setFetchingInfo(true);
    setDlInfo(null);
    try {
      const res = await fetch(`${API_BASE}/info`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: dlUrl })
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
    playClickSound();
    try {
      await fetch(`${API_BASE}/download`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: dlUrl, type, format_id, title: dlInfo?.title })
      });
      fetchActiveDownloads();
      setShowDownloader(false);
      setDlInfo(null);
      setDlUrl('');
    } catch (e) {
      alert('Ошибка при запуске скачивания');
    }
  };

  const cancelDownload = async (downloadId) => {
    playClickSound();
    try {
      await fetch(`${API_BASE}/download/cancel`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ downloadId })
      });
      fetchActiveDownloads();
    } catch (e) {
      alert('Ошибка при отмене загрузки');
    }
  };

  const featuredMovie = movies.length > 0 ? movies[movies.length - 1] : null;

  return (
    <>
      <div 
        className="ambient-bg" 
        style={{ 
          backgroundImage: hoveredPoster ? `url(${hoveredPoster})` : (featuredMovie ? `url(${featuredMovie.poster})` : 'none'),
          backgroundPosition: `${mousePos.x}% ${mousePos.y}%`
        }}
      ></div>
      
      <div 
        className="mouse-spotlight" 
        style={{ left: `${mousePos.x}vw`, top: `${mousePos.y}vh` }}
      ></div>

      <div className="app-container">
        <header className="header">
          <div className="logo" onClick={playClickSound} style={{cursor: 'pointer'}}>
            <Film color="#ff3366" size={38} />
            <span>Sonor</span>Flix
          </div>
          <div className="nav-buttons" style={{display: 'flex', gap: '1rem', alignItems: 'center'}}>
            {activeDownloads.length > 0 && (
              <div className="active-dl-badge" onClick={() => { playClickSound(); setShowDownloader(true); }} style={{cursor: 'pointer'}}>
                <div className="spinner"></div> Загрузок: {activeDownloads.length}
              </div>
            )}
            <button className="btn" onClick={() => { playClickSound(); setShowDownloader(!showDownloader); }} onMouseEnter={playHoverSound}>
              <DownloadCloud size={20} /> Загрузить медиа
            </button>
          </div>
        </header>

        <main className="main-content">
          {showDownloader && (
            <div className="downloader-panel">
              <h2 className="section-title">Менеджер загрузок</h2>
              <p style={{color: 'var(--text-secondary)'}}>TikTok / YouTube / Instagram напрямую на твой сервер</p>
              
              <div className="input-group">
                <input 
                  type="text" 
                  className="url-input" 
                  placeholder="Вставь ссылку сюда..."
                  value={dlUrl}
                  onChange={e => setDlUrl(e.target.value)}
                />
                <button className="btn" onClick={handleFetchFormats} disabled={fetchingInfo} onMouseEnter={playHoverSound}>
                  {fetchingInfo ? 'Анализируем...' : 'Найти форматы'}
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
                      <button className="format-btn active" onClick={() => handleDownload('best')} onMouseEnter={playHoverSound} style={{display: 'flex', alignItems: 'center', gap: '8px'}}>
                        <Sparkles size={16} /> АВТО (Лучшее качество)
                      </button>
                      {dlInfo.formats.map(f => (
                        <button key={f.format_id} className="format-btn" onClick={() => handleDownload('custom', f.format_id)} onMouseEnter={playHoverSound}>
                          {f.resolution} {f.fps} <small style={{opacity: 0.5}}>({f.filesize})</small>
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              )}

              {activeDownloads.length > 0 && (
                <div className="active-downloads-section" style={{marginTop: '2rem'}}>
                  <h3 className="section-title" style={{fontSize: '1.4rem'}}>Текущие загрузки</h3>
                  <div style={{display: 'flex', flexDirection: 'column', gap: '1rem', marginTop: '1rem'}}>
                    {activeDownloads.map(dl => (
                      <div key={dl.id} className="active-dl-card" style={{display: 'flex', justifyContent: 'space-between', alignItems: 'center', background: 'rgba(0,0,0,0.4)', padding: '1rem', borderRadius: '12px'}}>
                        <div style={{flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap'}}>
                          <strong>{dl.title}</strong>
                          <div style={{fontSize: '0.8rem', color: 'var(--text-secondary)'}}>Загрузка в процессе...</div>
                        </div>
                        <button className="btn" style={{background: 'rgba(255,50,50,0.2)', color: '#ff4444', border: '1px solid #ff4444'}} onClick={() => cancelDownload(dl.id)} onMouseEnter={playHoverSound}>
                          <X size={16} /> Отменить
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {!showDownloader && featuredMovie && (
            <div className="hero-banner">
              <div className="hero-content">
                <h1 className="hero-title">{featuredMovie.title}</h1>
                <p className="hero-desc">Недавно загруженное видео. Готово к просмотру в лучшем качестве без рекламы и буферизации.</p>
                <div className="hero-actions">
                  <button className="hero-btn primary" onClick={() => { playClickSound(); setActiveMovie(featuredMovie); }} onMouseEnter={playHoverSound}>
                    <Play size={24} fill="currentColor" /> Смотреть
                  </button>
                  <button className="hero-btn secondary" onMouseEnter={playHoverSound}>
                    <Info size={24} /> Подробнее
                  </button>
                </div>
              </div>
              <div className="hero-gradient"></div>
              <img src={featuredMovie.poster} alt="hero" className="hero-bg-img" />
            </div>
          )}

          {loading ? <div className="loader">Загрузка библиотеки...</div> : null}
          
          <div className="section-header" style={{marginTop: '3rem', marginBottom: '1.5rem'}}>
            <h2 className="section-title">Твоя библиотека</h2>
          </div>

          <div className="movie-grid">
            {movies.map(movie => (
              <div 
                key={movie.id} 
                className="movie-card" 
                onClick={() => { playClickSound(); setActiveMovie(movie); }}
                onMouseEnter={() => { playHoverSound(); setHoveredPoster(movie.poster); }}
                onMouseLeave={() => setHoveredPoster(null)}
              >
                <div className="poster-container">
                  <img src={movie.poster} alt={movie.title} className="poster" loading="lazy" />
                  <div className="play-overlay">
                    <button className="play-button"><Play fill="currentColor" size={30} /></button>
                  </div>
                  <button 
                    className="delete-movie-btn"
                    onClick={(e) => handleDelete(e, movie.filename)}
                    title="Удалить видео"
                    onMouseEnter={playHoverSound}
                  >
                    <Trash2 size={18} />
                  </button>
                </div>
                <div className="movie-info">
                  <div className="movie-title">{movie.title}</div>
                </div>
              </div>
            ))}
          </div>
        </main>

        {activeMovie && <CustomVideoPlayer movie={activeMovie} onClose={() => { playClickSound(); setActiveMovie(null); }} />}
      </div>
    </>
  );
}

function CustomVideoPlayer({ movie, onClose }) {
  const videoRef = useRef(null);
  const [isPlaying, setIsPlaying] = useState(true);
  const [progress, setProgress] = useState(0);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [isMuted, setIsMuted] = useState(false);
  const [showControls, setShowControls] = useState(true);
  const [isCasting, setIsCasting] = useState(false);
  const timeoutRef = useRef(null);

  useEffect(() => {
    document.body.style.overflow = 'hidden';
    return () => { document.body.style.overflow = 'auto'; };
  }, []);

  const handleMouseMove = () => {
    setShowControls(true);
    clearTimeout(timeoutRef.current);
    timeoutRef.current = setTimeout(() => {
      if (isPlaying && !isCasting) setShowControls(false);
    }, 2500);
  };

  const togglePlay = () => {
    if (isCasting) return;
    if (videoRef.current.paused) {
      videoRef.current.play();
      setIsPlaying(true);
    } else {
      videoRef.current.pause();
      setIsPlaying(false);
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

  const handleTimeUpdate = () => {
    if (isCasting) return;
    const current = videoRef.current.currentTime;
    const total = videoRef.current.duration;
    setCurrentTime(current);
    setProgress((current / total) * 100);
  };

  const handleProgressClick = (e) => {
    if (isCasting) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const pos = (e.clientX - rect.left) / rect.width;
    videoRef.current.currentTime = pos * videoRef.current.duration;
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

  const skip = (amount) => {
    if (isCasting) return;
    videoRef.current.currentTime += amount;
  };

  return (
    <div className="player-overlay" onMouseMove={handleMouseMove}>
      <button className="close-btn" onClick={onClose}><X size={28} /></button>
      
      <div className={`player-wrapper ${isCasting ? 'casting-mode' : ''}`}>
        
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
          <video 
            ref={videoRef}
            autoPlay 
            onClick={togglePlay}
            onTimeUpdate={handleTimeUpdate}
            onLoadedMetadata={(e) => setDuration(e.target.duration)}
            src={`${API_BASE}/stream/${encodeURIComponent(movie.filename)}`}
          />
        )}
        
        <div className={`custom-controls ${showControls ? 'active' : ''}`}>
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
              <button 
                className={`control-btn cast-btn ${isCasting ? 'active-cast' : ''}`} 
                onClick={toggleCast}
                title="Play on Server Screen (Steam Link)"
              >
                <Tv size={24} color={isCasting ? "var(--accent-color)" : "white"} />
              </button>
              <span style={{color: 'white', fontWeight: 700, fontSize: '1.2rem', marginLeft: '1rem'}}>{movie.title}</span>
              <button className="control-btn" onClick={toggleFullscreen} style={{marginLeft: '1rem'}}><Maximize size={24} /></button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
