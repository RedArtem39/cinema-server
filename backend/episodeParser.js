const axios = require('axios');

const VIDEO_EXT = /\.(mp4|mkv|avi|webm)$/i;

function isVideoFile(fileName) {
    return VIDEO_EXT.test(fileName || '');
}

// Упорядочены от самых однозначных к менее строгим. Возвращает null, если
// не уверены — тогда решение отдаётся LLM-фолбэку, а не угадывается вслепую.
const PATTERNS = [
    /\bS\d{1,2}E(\d{1,3})\b/i,                    // S01E05
    /(?:серия|эпизод)\s*№?\s*(\d{1,3})\b/i,       // Серия 5 / Эпизод №05
    /\bepisode\s*(\d{1,3})\b/i,                   // Episode 05
    /\bep\.?\s*(\d{1,3})\b/i,                     // Ep.05 / Ep 05
    /-\s*(\d{1,3})(?:v\d+)?\s*(?:[\[(.]|$|\s)/,   // Show Name - 05v2 [1080p]
    /[\[(](\d{1,3})[\])]/,                        // [05] — только чистое число, без "1080p"/"(2024)" с буквами
    /\b(\d{1,3})\s*(?:of|\/)\s*\d{1,3}\b/i         // 05 of 12
];

function regexGuessEpisode(fileName) {
    for (const pattern of PATTERNS) {
        const match = fileName.match(pattern);
        if (match) {
            const n = parseInt(match[1], 10);
            if (Number.isFinite(n) && n > 0 && n < 1000) return n;
        }
    }
    return null;
}

async function llmGuessEpisodes(fileNames) {
    if (!process.env.OPENROUTER_API_KEY || fileNames.length === 0) return {};

    const model = process.env.OPENROUTER_MODEL || 'deepseek/deepseek-v4-flash-0731';
    try {
        const response = await axios.post('https://openrouter.ai/api/v1/chat/completions', {
            model,
            temperature: 0,
            messages: [
                {
                    role: 'system',
                    content: 'Ты извлекаешь номер серии аниме из имени файла торрент-релиза. ' +
                        'Отвечай ТОЛЬКО валидным JSON-массивом вида [{"fileName":"...","episode":5}], ' +
                        'без пояснений и markdown. Если номер серии в имени файла не определить ' +
                        '(например это опенинг/спецвыпуск/неполное имя), ставь "episode": null.'
                },
                { role: 'user', content: JSON.stringify(fileNames) }
            ]
        }, {
            headers: {
                'Authorization': `Bearer ${process.env.OPENROUTER_API_KEY}`,
                'Content-Type': 'application/json'
            },
            timeout: 20000
        });

        const text = response.data?.choices?.[0]?.message?.content || '';
        const jsonMatch = text.match(/\[[\s\S]*\]/);
        if (!jsonMatch) return {};

        const parsed = JSON.parse(jsonMatch[0]);
        const map = {};
        for (const item of parsed) {
            if (item && typeof item.fileName === 'string' && item.episode != null) {
                const n = Number(item.episode);
                if (Number.isFinite(n) && n > 0 && n < 1000) map[item.fileName] = n;
            }
        }
        return map;
    } catch (err) {
        console.error('OpenRouter episode parse failed:', err.message);
        return {};
    }
}

// fileNames: string[] -> [{ fileName, episode: number|null, source: 'regex'|'llm'|null }]
async function parseEpisodes(fileNames) {
    const results = fileNames.map(fileName => ({
        fileName,
        episode: isVideoFile(fileName) ? regexGuessEpisode(fileName) : null,
        source: null
    }));
    results.forEach(r => { if (r.episode != null) r.source = 'regex'; });

    const unresolved = results.filter(r => r.episode == null && isVideoFile(r.fileName));
    if (unresolved.length > 0) {
        const llmMap = await llmGuessEpisodes(unresolved.map(r => r.fileName));
        for (const r of unresolved) {
            if (llmMap[r.fileName] != null) {
                r.episode = llmMap[r.fileName];
                r.source = 'llm';
            }
        }
    }

    return results;
}

module.exports = { parseEpisodes, regexGuessEpisode, isVideoFile };
