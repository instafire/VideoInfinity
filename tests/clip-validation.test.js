/*
 * /api/clip speed/volume validation (node --test, spawns server_new.js on a
 * random port with a throwaway DB, same harness shape as test/timeline.test.js).
 *
 * Out-of-range speed/volume used to reach the ffmpeg filters verbatim
 * (atempo=/volume=) and fail as generic 500s; the duration math could also
 * go negative. They must now be rejected with 400 before any render starts,
 * and in-range values (including the atempo edge 0.25) must still render.
 */
const assert = require('node:assert/strict');
const { spawn, execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const ROOT = path.join(__dirname, '..');
const FFMPEG = require('ffmpeg-static');
const PORT = 4100 + Math.floor(Math.random() * 90);
const BASE = `http://127.0.0.1:${PORT}`;
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'vi-clip-validation-'));
const DB_FILE = path.join(TMP, 'test.sqlite');

async function api(method, url, body) {
    const res = await fetch(BASE + url, {
        method,
        headers: body ? { 'Content-Type': 'application/json' } : undefined,
        body: body ? JSON.stringify(body) : undefined
    });
    return { status: res.status, data: await res.json().catch(() => null) };
}

async function waitForServer(timeoutMs = 20000) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
        try {
            const res = await fetch(`${BASE}/api/projects`);
            if (res.ok) return;
        } catch (e) { /* not up yet */ }
        await new Promise((r) => setTimeout(r, 300));
    }
    throw new Error('Server did not start');
}

test('/api/clip validates speed and volume', async (t) => {
    const fixture = path.join(TMP, 'src.mp4');
    execFileSync(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-y',
        '-f', 'lavfi', '-i', 'testsrc2=size=320x240:rate=30:duration=2',
        '-f', 'lavfi', '-i', 'sine=frequency=220:sample_rate=48000:duration=2',
        '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-preset', 'ultrafast', '-c:a', 'aac', '-shortest', fixture]);

    const server = spawn(process.execPath, ['server_new.js'], {
        cwd: ROOT,
        env: { ...process.env, PORT: String(PORT), DB_FILE },
        stdio: ['ignore', 'pipe', 'pipe']
    });
    t.after(() => {
        server.kill('SIGKILL');
        fs.rmSync(TMP, { recursive: true, force: true });
    });
    await waitForServer();

    const project = await api('POST', '/api/projects', { title: 'clip validation' });
    assert.equal(project.status, 200);
    const projectId = project.data.projectId;

    const form = new FormData();
    form.append('projectId', String(projectId));
    form.append('file', new Blob([fs.readFileSync(fixture)], { type: 'video/mp4' }), 'src.mp4');
    const uploadRes = await fetch(`${BASE}/api/upload`, { method: 'POST', body: form });
    const upload = await uploadRes.json();
    assert.equal(uploadRes.status, 200, JSON.stringify(upload));
    const sourceId = upload.videoId;
    t.after(() => {
        // Best-effort cleanup of the upload + its FULL clip inside public/.
        for (const p of [upload.filepath, upload.thumbnail]) {
            if (p) fs.rmSync(path.join(ROOT, 'public', p), { force: true });
        }
    });

    const clip = (extra) => api('POST', '/api/clip', {
        projectId, sourceId, start: 0, end: 2, name: 'probe', ...extra
    });

    for (const [label, extra] of [
        ['negative speed', { speed: -1 }],
        ['zero speed', { speed: 0 }],
        ['speed below 0.25', { speed: 0.1 }],
        ['speed above 4', { speed: 5 }],
        ['infinite speed', { speed: 'Infinity' }],
        ['non-numeric speed', { speed: 'fast' }],
        ['negative volume', { volume: -0.5 }],
        ['volume above 4', { volume: 10 }],
        ['infinite volume', { volume: 'Infinity' }]
    ]) {
        const res = await clip(extra);
        assert.equal(res.status, 400, `${label}: expected 400, got ${res.status} ${JSON.stringify(res.data)}`);
        assert.match(res.data.error, /Invalid (speed|volume)/);
    }

    // In-range values still render, including the atempo chain edge 0.25,
    // and the stored duration reflects the speed.
    const createdClipIds = [];
    t.after(() => {
        for (const id of createdClipIds) {
            fs.rmSync(path.join(ROOT, 'public', 'clips', `clip_${id}.mp4`), { force: true });
        }
    });
    for (const [label, extra, expectedDuration] of [
        ['speed 2', { speed: 2 }, 1],
        ['speed 0.25 (atempo chain)', { speed: 0.25 }, 8],
        ['volume 0 (mute)', { volume: 0 }, 2],
        ['no speed/volume (defaults)', {}, 2]
    ]) {
        const res = await clip(extra);
        assert.equal(res.status, 200, `${label}: expected 200, got ${res.status} ${JSON.stringify(res.data)}`);
        createdClipIds.push(res.data.clipId);
        const story = await api('GET', `/api/story?projectId=${projectId}`);
        const saved = story.data.clips.find((c) => c.unique_id === res.data.clipId);
        assert.ok(saved, `${label}: clip saved`);
        assert.ok(Math.abs(saved.duration - expectedDuration) < 0.01,
            `${label}: duration ${saved.duration} should be ~${expectedDuration}`);
        if (saved.thumbnail) {
            fs.rmSync(path.join(ROOT, 'public', saved.thumbnail), { force: true });
        }
    }
});
