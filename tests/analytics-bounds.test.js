/*
 * Analytics + bulk-delete input bounds (node --test, spawns server_new.js
 * on a random port with a throwaway DB, same harness shape as
 * test/timeline.test.js).
 *
 * /api/analytics/track accepted label/target of any length and
 * /api/delete_clips_bulk accepted an unbounded id list; both must now
 * reject oversize input with 400 while normal input still works.
 */
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const ROOT = path.join(__dirname, '..');
const PORT = 4200 + Math.floor(Math.random() * 90);
const BASE = `http://127.0.0.1:${PORT}`;
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'vi-analytics-bounds-'));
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

test('analytics label/target lengths and bulk-delete list size are bounded', async (t) => {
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

    const project = await api('POST', '/api/projects', { title: 'bounds' });
    assert.equal(project.status, 200);
    const projectId = project.data.projectId;

    const track = (extra) => api('POST', '/api/analytics/track', {
        projectId, label: 'Chose left', target: 'clip-1', ...extra
    });

    const okRes = await track({});
    assert.equal(okRes.status, 200, JSON.stringify(okRes.data));

    const longLabel = await track({ label: 'x'.repeat(201) });
    assert.equal(longLabel.status, 400);
    assert.match(longLabel.data.error, /label too long/i);

    const longTarget = await track({ target: 'y'.repeat(201) });
    assert.equal(longTarget.status, 400);
    assert.match(longTarget.data.error, /target too long/i);

    const atCap = await track({ label: 'x'.repeat(200), target: 'y'.repeat(200) });
    assert.equal(atCap.status, 200, 'exactly at the cap is accepted');

    const uuid = () => '00000000-0000-4000-8000-' + Math.floor(Math.random() * 1e12).toString().padStart(12, '0');
    const tooMany = await api('POST', '/api/delete_clips_bulk', { ids: Array.from({ length: 501 }, uuid) });
    assert.equal(tooMany.status, 400);
    assert.match(tooMany.data.error, /Too many IDs/);

    const small = await api('POST', '/api/delete_clips_bulk', { ids: [uuid(), uuid()] });
    assert.equal(small.status, 200, JSON.stringify(small.data));
    assert.equal(small.data.count, 0, 'unknown ids delete nothing but are not an error');
});
