# cinema-server

Домашний медиа-сервер: качает видео (YouTube через yt-dlp, торренты через WebTorrent, аниме через поиск по трекерам) в локальную библиотеку и стримит их в браузер. Backend на Node.js/Express + Socket.IO, frontend на React + Vite.

## Возможности

- Библиотека фильмов/сериалов с прогрессом просмотра (`/api/movies`, `/api/progress`)
- Поиск и загрузка с YouTube (`yt-dlp`)
- Поиск и загрузка торрентов, включая аниме-трекеры (`webtorrent`)
- Прямой стрим файла или торрента в браузер без ожидания полной загрузки
- Расшаривание файла по временной ссылке (`/api/share`)
- Каст на локальный `mpv` и запуск Steam с виртуальным дисплеем — эти два эндпоинта рассчитаны на то, что backend выполняется прямо на хост-машине с диспреем/GPU, и **не будут работать внутри Docker-контейнера**

## Быстрый старт (Docker)

```bash
cp backend/.env.example backend/.env   # и впиши свои ключи, если нужны
docker compose up --build
```

- Frontend: http://localhost:8080
- Backend API: http://localhost:5000

Библиотека монтируется как volume `./backend/movies` — можно указать любую директорию с фильмами прямо в `docker-compose.yml`.

## Быстрый старт (без Docker)

Требуется Node.js 22+, а также `ffmpeg`, `yt-dlp` и (опционально) `mpv` в PATH.

```bash
cd backend && npm install && cp .env.example .env && node server.js
cd frontend && npm install && npm run dev
```

Или просто `start.bat` на Windows — поднимет оба процесса сразу.

## Переменные окружения

См. `backend/.env.example`:

| Переменная | Назначение |
|---|---|
| `OPENROUTER_API_KEY` | ключ OpenRouter для LLM-фич (например, автоматизация поиска/описаний) |
| `OPENROUTER_MODEL` | модель OpenRouter |

## Структура

```
backend/    Express + Socket.IO API, WebTorrent, yt-dlp
frontend/   React + Vite SPA
```

## Лицензия

MIT, см. [LICENSE](LICENSE). Проект предназначен для личного использования с собственной медиатекой — соблюдение авторских прав на скачиваемый контент лежит на пользователе.
