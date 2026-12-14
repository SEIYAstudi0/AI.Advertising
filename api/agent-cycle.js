/**
 * Vercel Serverless Function: /api/agent-cycle
 * Menjalankan kerja nyata AI Manager, Agen 1 (SEO), Agen 2 (Writer), & Agen 3 (CMS Publisher)
 * Sinkron 100% dengan frontend index.html, Supabase Realtime, & WordPress REST API (opsional)
 */

export default async function handler(req, res) {
    // Izinkan CORS untuk keamanan akses dari frontend Bos
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

    if (req.method === 'OPTIONS') {
        return res.status(200).end();
    }

    const GEMINI_API_KEY = process.env.GEMINI_API_KEY;
    const SUPABASE_URL = process.env.SUPABASE_URL;
    const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
    const WP_SITE_URL = process.env.WP_SITE_URL;
    const WP_USER = process.env.WP_USER;
    const WP_APP_PASSWORD = process.env.WP_APP_PASSWORD;

    try {
        const body = req.method === 'POST' ? (req.body || {}) : {};
        const action = body.action || 'generate';

        // ============================================================
        // AKSI 1: AUTO-PUBLISH ARTIKEL KE WORDPRESS / CMS SAAT DI-APPROVE BOS
        // ============================================================
        if (action === 'publish') {
            const { approvalId, title, content } = body;
            let publishedUrl = null;

            // Jika kredensial WordPress diisi di Vercel Environment Variables, terbitkan otomatis
            if (WP_SITE_URL && WP_USER && WP_APP_PASSWORD) {
                const authToken = Buffer.from(`${WP_USER}:${WP_APP_PASSWORD}`).toString('base64');
                const wpRes = await fetch(`${WP_SITE_URL.replace(/\/$/, '')}/wp-json/wp/v2/posts`, {
                    method: 'POST',
                    headers: {
                        'Authorization': `Basic ${authToken}`,
                        'Content-Type': 'application/json'
                    },
                    body: JSON.stringify({
                        title: title,
                        content: (content || title).replace(/\n/g, '<br/>'),
                        status: 'publish'
                    })
                });

                if (wpRes.ok) {
                    const wpData = await wpRes.json();
                    publishedUrl = wpData.link || null;
                }
            }

            // Update status di Supabase jika terkonfigurasi
            if (SUPABASE_URL && SUPABASE_SERVICE_ROLE_KEY && approvalId) {
                await fetch(`${SUPABASE_URL}/rest/v1/boss_approvals?id=eq.${approvalId}`, {
                    method: 'PATCH',
                    headers: {
                        'apikey': SUPABASE_SERVICE_ROLE_KEY,
                        'Authorization': `Bearer ${SUPABASE_SERVICE_ROLE_KEY}`,
                        'Content-Type': 'application/json'
                    },
                    body: JSON.stringify({ status: 'approved' })
                });

                await insertSupabaseLog(
                    SUPABASE_URL,
                    SUPABASE_SERVICE_ROLE_KEY,
                    '🚀 Agen 3 (CMS Publisher)',
                    publishedUrl
                        ? `Artikel "${title}" resmi terbit di ${publishedUrl}`
                        : `Artikel "${title}" disetujui Bos & masuk antrean distribusi.`
                );
            }

            return res.status(200).json({
                success: true,
                publishedUrl
            });
        }

        // ============================================================
        // AKSI 2: GENERATE RISET KEYWORD & ARTIKEL SEO NYATA VIA GEMINI AI
        // (Dipanggil saat Bos klik "Jalankan Siklus AI" atau via cron-job.org tiap 6 jam)
        // ============================================================
        if (!GEMINI_API_KEY) {
            return res.status(400).json({
                success: false,
                error: 'GEMINI_API_KEY belum dipasang di Vercel Environment Variables.'
            });
        }

        const targetNiche = body.niche || 'Enterprise Cloud Security & AI FinTech';

        const prompt = `Kamu adalah tim AI Publisher Iklan (Agen 1 SEO Strategist & Agen 2 Senior Content Writer).
Tugas:
1. Pilih 1 topik kata kunci bernilai iklan tinggi (High-CPC) dalam niche: "${targetNiche}".
2. Buat judul artikel SEO yang menarik dan profesional dalam Bahasa Indonesia.
3. Tulis draf artikel lengkap (minimal 350 kata, terstruktur rapi dengan subjudul bernomor) yang mematuhi kebijakan Google AdSense (informatif, orisinal, aman untuk pengiklan).

Balas HANYA dalam format JSON valid tanpa markdown backticks seperti ini:
{
  "title": "Judul Artikel SEO",
  "category": "High-CPC SEO",
  "est_rpm": "$14.20",
  "content": "Isi lengkap artikel..."
}`;

        // Sistem fallback otomatis antar model Gemini agar bebas error 404 NOT_FOUND
        const candidateModels = [
            'gemini-3.5-flash-lite',
            'gemini-3-flash-preview',
            'gemini-2.5-flash',
            'gemini-flash-latest'
        ];

        let geminiJson = null;
        let lastApiError = '';

        for (const modelName of candidateModels) {
            const geminiRes = await fetch(
                `https://generativelanguage.googleapis.com/v1beta/models/${modelName}:generateContent?key=${GEMINI_API_KEY}`,
                {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        contents: [{ parts: [{ text: prompt }] }],
                        generationConfig: {
                            temperature: 0.7,
                            responseMimeType: 'application/json'
                        }
                    })
                }
            );

            if (geminiRes.ok) {
                geminiJson = await geminiRes.json();
                break;
            } else {
                lastApiError = await geminiRes.text();
                if (geminiRes.status !== 404) {
                    throw new Error(`Gemini API error (${modelName}): ${lastApiError}`);
                }
            }
        }

        if (!geminiJson) {
            throw new Error(`Semua model Gemini mengembalikan 404. Detail terakhir: ${lastApiError}`);
        }

        const rawText = geminiJson?.candidates?.[0]?.content?.parts?.[0]?.text || '{}';
        const cleanJsonText = rawText.replace(/^```json\s*/i, '').replace(/```\s*$/i, '').trim();
        const parsedDraft = JSON.parse(cleanJsonText);

        let savedRecord = {
            id: 'app-' + Date.now(),
            title: parsedDraft.title || `Analisis Peluang ${targetNiche}`,
            category: parsedDraft.category || 'High-CPC SEO',
            est_rpm: parsedDraft.est_rpm || '$13.50',
            submitted_by: '🤖 AI Manager + Agen 1 & 2',
            content: parsedDraft.content || 'Konten siap ditinjau Bos.'
        };

        // Simpan ke tabel Supabase boss_approvals & office_logs jika kunci Supabase tersedia
        if (SUPABASE_URL && SUPABASE_SERVICE_ROLE_KEY) {
            const insertRes = await fetch(`${SUPABASE_URL}/rest/v1/boss_approvals`, {
                method: 'POST',
                headers: {
                    'apikey': SUPABASE_SERVICE_ROLE_KEY,
                    'Authorization': `Bearer ${SUPABASE_SERVICE_ROLE_KEY}`,
                    'Content-Type': 'application/json',
                    'Prefer': 'return=representation'
                },
                body: JSON.stringify({
                    title: savedRecord.title,
                    category: savedRecord.category,
                    est_rpm: savedRecord.est_rpm,
                    submitted_by: savedRecord.submitted_by,
                    status: 'pending'
                })
            });

            if (insertRes.ok) {
                const insertedRows = await insertRes.json();
                if (insertedRows && insertedRows[0]) {
                    savedRecord.id = insertedRows[0].id;
                }
            }

            await insertSupabaseLog(
                SUPABASE_URL,
                SUPABASE_SERVICE_ROLE_KEY,
                '🤖 AI Manager (Gemini Live)',
                `Menyelesaikan draf nyata "${savedRecord.title}" — menunggu persetujuan Bos.`
            );
        }

        return res.status(200).json({
            success: true,
            draft: savedRecord
        });
    } catch (error) {
        return res.status(500).json({
            success: false,
            error: error.message || 'Terjadi kesalahan pada server agen AI.'
        });
    }
}

async function insertSupabaseLog(supabaseUrl, serviceKey, agentName, message) {
    try {
        await fetch(`${supabaseUrl}/rest/v1/office_logs`, {
            method: 'POST',
            headers: {
                'apikey': serviceKey,
                'Authorization': `Bearer ${serviceKey}`,
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({
                agent_name: agentName,
                message: message
            })
        });
    } catch (_) {
        // Abaikan error log non-kritis
    }
}
